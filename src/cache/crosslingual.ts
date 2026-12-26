import { pipeline } from "@huggingface/transformers";
import { resolveModelRevision } from "./model-manifest.js";
import { resolvePinnedModelPath, modelPipelineOptions } from "./pinned-model-path.js";
import { LRUCache } from "lru-cache";
import type { TranslationResult, ClassificationResult } from "./types.js";

/**
 * Bilingual OPUS-MT ONNX models per detected source language.
 *
 * por_Latn is deliberately absent: the whole Xenova/Helsinki-NLP pt OPUS-MT
 * set (incl. roa-en group models) was withdrawn/gated on Hugging Face (401 on
 * anonymous download, verified 2026-12-02). Portuguese queries pass through
 * untranslated instead of tripping the translation-failure backoff.
 * scripts/check-model-availability.mjs gates every listed ID in CI.
 */
export const OPUS_MT_REGISTRY: Record<string, string> = {
  tur_Latn: "Xenova/opus-mt-tr-en",
  fra_Latn: "Xenova/opus-mt-fr-en",
  deu_Latn: "Xenova/opus-mt-de-en",
  spa_Latn: "Xenova/opus-mt-es-en",
  ita_Latn: "Xenova/opus-mt-it-en",
  nld_Latn: "Xenova/opus-mt-nl-en",
  rus_Cyrl: "Xenova/opus-mt-ru-en",
  zho_Hans: "Xenova/opus-mt-zh-en",
  jpn_Jpan: "Xenova/opus-mt-ja-en",
};

export const LANG_DETECT_MODEL = "onnx-community/language_detection-ONNX";

const DEFAULT_ML_RETRY_BACKOFF_MS = 60_000;
const MAX_CACHED_TRANSLATION_MODELS = 3;

type TextPipeline = (text: string) => Promise<unknown>;

class TranslationProvider {
  private readonly models = new LRUCache<string, TextPipeline>({ max: MAX_CACHED_TRANSLATION_MODELS });
  private readonly loading = new Map<string, Promise<TextPipeline | null>>();
  private readonly failedUntil = new Map<string, number>();

  async translate(text: string, sourceLang: string): Promise<string> {
    const modelName = OPUS_MT_REGISTRY[sourceLang];
    if (!modelName) return text;

    if ((this.failedUntil.get(modelName) ?? 0) > performance.now()) return text;

    let model: TextPipeline | null | undefined = this.models.get(modelName);
    if (!model) {
      let pending = this.loading.get(modelName);
      if (!pending) {
        pending = Promise.resolve()
          .then(() => {
            const revision = resolveModelRevision(modelName);
            return pipeline(
              "translation",
              resolvePinnedModelPath(modelName, revision),
              modelPipelineOptions(revision),
            ) as unknown as Promise<TextPipeline>;
          })
          .then((loaded) => {
            this.models.set(modelName, loaded);
            this.failedUntil.delete(modelName);
            console.error(`Translation model loaded: ${modelName}`);
            return loaded;
          })
          .catch((e) => {
            this.failedUntil.set(modelName, performance.now() + DEFAULT_ML_RETRY_BACKOFF_MS);
            console.error("Translation model load failed (will retry after backoff):", e);
            return null;
          })
          .finally(() => {
            this.loading.delete(modelName);
          });
        this.loading.set(modelName, pending);
      }
      model = await pending;
      if (!model) return text;
    }
    const [result] = (await model(text)) as TranslationResult[];
    return result.translation_text;
  }
}

export class CrossLingualEngine {
  private langDetector: TextPipeline | null = null;
  private langDetectorLoading: Promise<TextPipeline | null> | null = null;
  private langDetectFailedUntil = 0;
  private translator: TranslationProvider;

  constructor() {
    this.translator = new TranslationProvider();
  }

  private async getLangDetector() {
    if (this.langDetectFailedUntil > performance.now()) return null;
    if (this.langDetector) return this.langDetector;

    if (!this.langDetectorLoading) {
      this.langDetectorLoading = Promise.resolve()
        .then(() => {
          const revision = resolveModelRevision(LANG_DETECT_MODEL);
          return pipeline(
            "text-classification",
            resolvePinnedModelPath(LANG_DETECT_MODEL, revision),
            modelPipelineOptions(revision),
          ) as unknown as Promise<TextPipeline>;
        })
        .then((detector) => {
          this.langDetector = detector;
          this.langDetectFailedUntil = 0;
          console.error("Language detection model loaded.");
          return detector;
        })
        .catch((e) => {
          this.langDetectFailedUntil = performance.now() + DEFAULT_ML_RETRY_BACKOFF_MS;
          console.error("Language detection model load failed (will retry after backoff):", e);
          return null;
        })
        .finally(() => {
          this.langDetectorLoading = null;
        });
    }
    return this.langDetectorLoading;
  }

  async detectLanguage(text: string): Promise<string> {
    try {
      const detector = await this.getLangDetector();
      if (!detector) return "eng_Latn";
      const [result] = (await detector(text)) as ClassificationResult[];
      return result.label;
    } catch (error) {
      console.error("Language detection error:", error);
      return "eng_Latn";
    }
  }

  shouldCrossSearch(intent: string, lang: string): boolean {
    const isEnglish = lang?.startsWith("eng_");
    if (isEnglish) return false;
    return intent === "technical" || intent === "general";
  }

  async translateToEnglish(text: string, lang: string): Promise<string> {
    return this.translator.translate(text, lang);
  }
}
