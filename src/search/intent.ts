import { pipeline } from "@huggingface/transformers";
import { resolveModelRevision } from "../cache/model-manifest.js";
import { resolvePinnedModelPath, modelPipelineOptions } from "../cache/pinned-model-path.js";
import { detectHeuristicIntent } from "./heuristics.js";
import type { SearchIntent } from "./types.js";

export type { SearchIntent };

export type IntentDetection = {
  intent: SearchIntent;
  source: "heuristic" | "classifier";
};

export interface IntentClassifier {
  classify(query: string): Promise<SearchIntent>;
}

export interface IntentDetector {
  detect(query: string): Promise<IntentDetection>;
}

const LABEL_TO_INTENT: Record<string, SearchIntent> = {
  "software development and technical documentation": "technical",
  "research comparison and evidence gathering": "research",
  "current news and recent events": "news",
  "companies vendors and competitors": "commercial",
  "shopping products prices and deals": "shopping",
  "local places and nearby services": "local",
  "official website documentation or specific page": "navigational",
  "general information": "general",
};

const LABELS = Object.keys(LABEL_TO_INTENT);

type ZeroShotRunner = (query: string, labels: string[]) => Promise<{ labels: string[]; scores: number[] }>;

export type PipelineLoader = (
  task: "zero-shot-classification",
  model: string,
  options?: { revision?: string; cache_dir?: string },
) => Promise<ZeroShotRunner>;

/** Default intent model; exported so the CI availability check can probe it. */
export const DEFAULT_INTENT_MODEL = "Xenova/nli-deberta-v3-xsmall";

export class SearchIntentClassifier implements IntentClassifier {
  private classifier: ZeroShotRunner | null = null;
  private classifierLoadPromise: Promise<ZeroShotRunner | null> | null = null;
  private classifierFailedUntil = 0;
  private readonly retryBackoffMs: number;
  private readonly maxConcurrent: number;
  private readonly maxQueued: number;
  private active = 0;
  private readonly waiters: Array<() => void> = [];

  constructor(
    private readonly modelName = DEFAULT_INTENT_MODEL,
    private readonly loadPipeline: PipelineLoader = pipeline as unknown as PipelineLoader,
    options: { retryBackoffMs?: number; maxConcurrent?: number; maxQueued?: number } = {},
  ) {
    this.retryBackoffMs = options.retryBackoffMs ?? 60_000;
    this.maxConcurrent = options.maxConcurrent ?? 2;
    this.maxQueued = options.maxQueued ?? 16;
  }

  private async getClassifier(): Promise<ZeroShotRunner | null> {
    if (this.classifierFailedUntil > performance.now()) return null;
    if (this.classifier) return this.classifier;

    if (!this.classifierLoadPromise) {
      const revision = resolveModelRevision(this.modelName);
      const options = modelPipelineOptions(revision);
      this.classifierLoadPromise = (
        options
          ? this.loadPipeline("zero-shot-classification", resolvePinnedModelPath(this.modelName, revision), options)
          : this.loadPipeline("zero-shot-classification", this.modelName)
      )
        .then((classifier) => {
          this.classifier = classifier;
          this.classifierFailedUntil = 0;
          return classifier;
        })
        .catch((error) => {
          this.classifierFailedUntil = performance.now() + this.retryBackoffMs;
          console.error("Intent classification model load failed (will retry after backoff):", error);
          return null;
        })
        .finally(() => {
          this.classifierLoadPromise = null;
        });
    }

    return this.classifierLoadPromise;
  }

  private acquireSlot(): Promise<boolean> {
    if (this.active < this.maxConcurrent) {
      this.active += 1;
      return Promise.resolve(true);
    }
    if (this.waiters.length >= this.maxQueued) {
      return Promise.resolve(false);
    }
    return new Promise((resolve) => {
      this.waiters.push(() => resolve(true));
    });
  }

  private releaseSlot(): void {
    const next = this.waiters.shift();
    if (next) next();
    else this.active -= 1;
  }

  async classify(query: string): Promise<SearchIntent> {
    const acquired = await this.acquireSlot();
    if (!acquired) return "general";
    try {
      const classifier = await this.getClassifier();
      if (!classifier) return "general";

      const output = await classifier(query, LABELS);
      return LABEL_TO_INTENT[output.labels[0]] ?? "general";
    } catch (error) {
      console.error("Intent classification error:", error);
      return "general";
    } finally {
      this.releaseSlot();
    }
  }
}

export class SearchIntentDetector implements IntentDetector {
  constructor(private readonly classifier: IntentClassifier = new SearchIntentClassifier()) {}

  async detect(query: string): Promise<IntentDetection> {
    const heuristic = detectHeuristicIntent(query);
    if (heuristic) return { intent: heuristic, source: "heuristic" };
    return {
      intent: await this.classifier.classify(query),
      source: "classifier",
    };
  }
}
