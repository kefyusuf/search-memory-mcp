import type { IEmbeddingProvider, IVectorStore, SearchResultItem, CacheMetadata } from "./types.js";
import { SearchIntentDetector, type IntentDetector, type SearchIntent } from "../search/intent.js";
import { cosineSimilarity } from "./utils.js";
import { InvocationError, throwIfAborted } from "../runtime/request-context.js";
import { DEFAULT_EMBEDDING_IDENTITY } from "./model-manifest.js";
import { DEFAULT_SEARCH_CACHE_TTL_MS } from "./search-ttl.js";

const TTL_MAP: Record<string, number> = {
  price: 15 * 60 * 1000, // 15 minutes
  news: 1 * 60 * 60 * 1000, // 1 Hour
  blog: 5 * 24 * 60 * 60 * 1000, // 5 Days
  docs: 30 * 24 * 60 * 60 * 1000, // 30 Days
  technical: 30 * 24 * 60 * 60 * 1000, // 30 Days
  social: 3 * 24 * 60 * 60 * 1000, // 3 Days
  general: 7 * 24 * 60 * 60 * 1000, // 7 Days
};

export const DEFAULT_SEMANTIC_SIMILARITY_THRESHOLD = 0.75;

/**
 * Resolves the semantic cache similarity threshold from an optional env value.
 * Accepts values in (0, 1]; invalid or out-of-range values fall back to 0.75.
 */
export function resolveSemanticSimilarityThreshold(raw?: string): number {
  if (!raw?.trim()) return DEFAULT_SEMANTIC_SIMILARITY_THRESHOLD;
  const parsed = Number.parseFloat(raw.trim());
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 1) {
    return DEFAULT_SEMANTIC_SIMILARITY_THRESHOLD;
  }
  return parsed;
}

const SEMANTIC_RANK_WEIGHT = 0.7;
const FUSION_RANK_WEIGHT = 0.3;
/** Cap in-flight result embeddings per re-rank so a large candidate set cannot overflow the provider's bounded inference queue. */
const RERANK_EMBED_BATCH_SIZE = 8;

export class SemanticCache {
  private embeddingProvider: IEmbeddingProvider;
  private vectorStore: IVectorStore;
  private intentDetector: IntentDetector;
  private threshold: number;
  private readonly embeddingIdentity: string;

  constructor(
    embeddingProvider: IEmbeddingProvider,
    vectorStore: IVectorStore,
    threshold: number = DEFAULT_SEMANTIC_SIMILARITY_THRESHOLD,
    intentDetector: IntentDetector = new SearchIntentDetector(),
  ) {
    this.embeddingProvider = embeddingProvider;
    this.vectorStore = vectorStore;
    this.intentDetector = intentDetector;
    this.threshold = threshold;
    this.embeddingIdentity = embeddingProvider.embeddingIdentity ?? DEFAULT_EMBEDDING_IDENTITY;
  }

  async detectIntent(query: string): Promise<SearchIntent> {
    return (await this.intentDetector.detect(query)).intent;
  }

  close(): void {
    this.vectorStore.close();
  }

  private async getQueryVector(
    query: string,
    precomputed?: number[] | null,
    signal?: AbortSignal,
  ): Promise<number[] | null> {
    throwIfAborted(signal);
    this.vectorStore.assertAccess?.("search:read");
    const vector =
      precomputed !== undefined ? precomputed : await this.embeddingProvider.getEmbedding(query, { signal });
    throwIfAborted(signal);
    this.vectorStore.assertAccess?.("search:read");
    if (!vector || vector.length === 0) return null;
    return vector;
  }

  /** Compute the query vector once so a request can share it across get/set/re-rank. */
  async embedQuery(query: string, signal?: AbortSignal): Promise<number[] | null> {
    return this.getQueryVector(query, undefined, signal);
  }

  // --- Semantic Search Cache ---

  async get(
    query: string,
    namespace?: string,
    queryVector?: number[] | null,
    signal?: AbortSignal,
  ): Promise<SearchResultItem[] | null> {
    try {
      const vector = await this.getQueryVector(query, queryVector, signal);
      if (!vector) return null;

      const matches = await this.vectorStore.search(vector, 5, namespace, this.embeddingIdentity);
      this.vectorStore.assertAccess?.("search:read");

      for (const match of matches) {
        if (match.score < this.threshold) continue;
        const matchNamespace = match.metadata.namespace ?? "fallback";
        if (namespace && matchNamespace !== namespace) continue;
        if (
          match.metadata.embeddingIdentity !== undefined &&
          match.metadata.embeddingIdentity !== this.embeddingIdentity
        ) {
          continue;
        }

        const age = Date.now() - match.metadata.timestamp;
        if (age > (match.metadata.ttlMs ?? DEFAULT_SEARCH_CACHE_TTL_MS)) {
          console.error(`Cache expired (age: ${Math.round(age / 1000 / 60)}m)`);
          continue;
        }
        console.error(`Cache Hit! Similarity: ${match.score.toFixed(4)} namespace: ${matchNamespace}`);
        return match.metadata.results;
      }
    } catch (error) {
      if (error instanceof InvocationError) throw error;
      this.vectorStore.assertAccess?.("search:read");
      console.error("Cache lookup error:", error);
    }
    return null;
  }

  async set(
    query: string,
    results: SearchResultItem[],
    namespace?: string,
    options: { ttlMs?: number; signal?: AbortSignal | undefined } = {},
    queryVector?: number[] | null,
  ): Promise<void> {
    try {
      const vector = await this.getQueryVector(query, queryVector, options.signal);
      if (!vector) return;

      const ns = namespace ?? "fallback";
      const normalized = `${ns}|${query.trim().toLowerCase()}`;
      const id = Buffer.from(normalized).toString("base64");
      const metadata: CacheMetadata = {
        query,
        results,
        timestamp: Date.now(),
        namespace: ns,
        embeddingIdentity: this.embeddingIdentity,
        ...(options.ttlMs === undefined ? {} : { ttlMs: options.ttlMs }),
      };
      await this.vectorStore.add(id, vector, metadata);
    } catch (error) {
      if (error instanceof InvocationError) throw error;
      this.vectorStore.assertAccess?.("search:read");
      console.error("Cache set error:", error);
    }
  }

  async clearSearchCache(): Promise<void> {
    try {
      this.vectorStore.assertAccess?.("cache:manage");
      await this.vectorStore.clear();
      console.error("Search cache cleared.");
    } catch (error) {
      if (error instanceof InvocationError) throw error;
      this.vectorStore.assertAccess?.("cache:manage");
      console.error("Clear cache error:", error);
    }
  }

  getCacheStats(): { contentCount: number; vectorCount: number } {
    return this.vectorStore.getStats();
  }

  deleteExpiredContent(): number {
    // Use 30 days as the max possible TTL (docs/technical category)
    const MAX_TTL_MS = 30 * 24 * 60 * 60 * 1000;
    return this.vectorStore.deleteExpiredContent(MAX_TTL_MS);
  }

  deleteExpiredSemantic(): number {
    return this.vectorStore.deleteExpiredSemantic?.(DEFAULT_SEARCH_CACHE_TTL_MS) ?? 0;
  }

  deleteExpired(): { content: number; semantic: number } {
    return {
      content: this.deleteExpiredContent(),
      semantic: this.deleteExpiredSemantic(),
    };
  }

  // --- Full Content Cache with TTL ---

  private intentToContentCategory(intent: SearchIntent): string {
    if (intent === "news") return "news";
    if (intent === "technical") return "technical";
    return "general";
  }

  async getCachedContent(url: string): Promise<string | null> {
    return (await this.getCachedContentEntry(url))?.content ?? null;
  }

  /** Cached page with when it was fetched and, when known, when it was published. */
  async getCachedContentEntry(
    url: string,
  ): Promise<{ content: string; fetchedAt: number; publishedAt?: string } | null> {
    this.vectorStore.assertAccess?.("content:read");
    const entry = await this.vectorStore.getContent(url);
    this.vectorStore.assertAccess?.("content:read");
    if (!entry) return null;

    const ttl = TTL_MAP[entry.category] || TTL_MAP.general;
    const isExpired = Date.now() - entry.timestamp > ttl;

    if (isExpired) {
      console.error(`Cache expired for ${url} (Category: ${entry.category})`);
      return null;
    }

    console.error(`Content Cache Hit for ${url}`);
    return {
      content: entry.content,
      fetchedAt: entry.timestamp,
      ...(entry.publishedAt ? { publishedAt: entry.publishedAt } : {}),
    };
  }

  async setCachedContent(
    url: string,
    content: string,
    title: string,
    intent?: SearchIntent,
    publishedAt?: string,
  ): Promise<void> {
    const category = intent ? this.intentToContentCategory(intent) : this.detectCategory(url, title);
    await this.vectorStore.setContent(url, content, category, publishedAt);
  }

  private detectCategory(url: string, title: string): string {
    const combined = `${url} ${title}`.toLowerCase();

    if (/\b(docs|wiki|tutorial|learn|documentation|guide|stackoverflow|api)\b/.test(combined)) return "docs";
    if (/\b(news|haber|breaking|daily|journal|gazete)\b/.test(combined)) return "news";
    if (/\b(reddit|forum|community|discord)\b/.test(combined)) return "social";
    if (/\b(blog|article|medium\.com|substack)\b/.test(combined)) return "blog";

    return "general";
  }

  // --- Semantic Re-ranking ---

  async reRankResults(
    query: string,
    results: SearchResultItem[],
    limit: number = 5,
    precomputed?: number[] | null,
    signal?: AbortSignal,
  ): Promise<SearchResultItem[]> {
    if (results.length === 0) return results;

    const queryVector = await this.getQueryVector(query, precomputed, signal);
    if (!queryVector) return results;

    try {
      const semanticallyScored: Array<SearchResultItem & { semanticScore: number }> = [];
      for (let start = 0; start < results.length; start += RERANK_EMBED_BATCH_SIZE) {
        throwIfAborted(signal);
        const batch = results.slice(start, start + RERANK_EMBED_BATCH_SIZE);
        const scored = await Promise.all(
          batch.map(async (res) => {
            const text = `${res.title} ${res.snippet}`;
            const resVector = await this.embeddingProvider.getEmbedding(text, { signal });
            if (resVector.length === 0) return { ...res, semanticScore: 0 };
            const score = cosineSimilarity(queryVector, resVector);
            return { ...res, semanticScore: score };
          }),
        );
        semanticallyScored.push(...scored);
      }

      const maxFusionScore = semanticallyScored.reduce((max, result) => Math.max(max, result.fusionScore ?? 0), 0);

      const rankedResults = semanticallyScored.map((result) => {
        const normalizedFusionScore = maxFusionScore > 0 ? (result.fusionScore ?? 0) / maxFusionScore : 0;
        const rankingScore =
          maxFusionScore > 0
            ? result.semanticScore * SEMANTIC_RANK_WEIGHT + normalizedFusionScore * FUSION_RANK_WEIGHT
            : result.semanticScore;
        return { ...result, rankingScore };
      });

      rankedResults.sort((a, b) => b.rankingScore - a.rankingScore);
      this.vectorStore.assertAccess?.("search:read");
      return rankedResults.slice(0, limit).map(({ rankingScore: _rankingScore, ...result }) => result);
    } catch (error) {
      if (error instanceof InvocationError) throw error;
      this.vectorStore.assertAccess?.("search:read");
      console.error("Re-ranking error:", error);
      return results.slice(0, limit);
    }
  }
}
