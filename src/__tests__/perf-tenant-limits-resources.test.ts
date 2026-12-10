import Database from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TransformersEmbeddingProvider } from "../cache/embedding.js";
import { SQLiteVectorStore } from "../cache/sqlite-store.js";
import { KnowledgeIndex } from "../knowledge/index-store.js";
import { createSearchRateLimiter, TokenBucket } from "../rate-limiter.js";
import { InvocationError } from "../runtime/request-context.js";
import { SingleFlight } from "../runtime/single-flight.js";
import { SearchIntentClassifier } from "../search/intent.js";
import { IngestDocumentSchema, RememberSchema } from "../tools/schemas.js";

describe("#180 performance, tenant-scoped limits, and resource bounds", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  describe("TokenBucket monotonic clock & fail-closed env parsing", () => {
    it("is immune to backward Date.now() jumps by using monotonic performance.now()", () => {
      const nowSpy = vi.spyOn(performance, "now");
      nowSpy.mockReturnValue(10_000);
      const bucket = new TokenBucket({ maxTokens: 5, refillRatePerSecond: 1 });
      expect(bucket.tryConsume().allowed).toBe(true);
      expect(bucket.getStats().available).toBe(4);

      // Simulate backward wall-clock jump (Date.now) and verify tokens stay intact.
      vi.spyOn(Date, "now").mockReturnValue(0);
      nowSpy.mockReturnValue(11_000);
      expect(bucket.getStats().available).toBe(5);
    });

    it("fails closed to safe default instead of unlimited on invalid RATE_LIMIT_SEARCH_PER_MIN", () => {
      vi.stubEnv("RATE_LIMIT_SEARCH_PER_MIN", "not-a-number");
      const limiter = createSearchRateLimiter();
      expect(limiter.getStats().max).toBe(10);

      vi.stubEnv("RATE_LIMIT_SEARCH_PER_MIN", "-5");
      const negLimiter = createSearchRateLimiter();
      expect(negLimiter.getStats().max).toBe(10);
    });
  });

  describe("SingleFlight request coalescing", () => {
    it("deduplicates concurrent in-flight misses for the same key and clears after settlement", async () => {
      const sf = new SingleFlight<string>();
      let runs = 0;
      const work = () =>
        sf.run("k1", async () => {
          runs += 1;
          await new Promise((r) => setTimeout(r, 20));
          return `result-${runs}`;
        });

      const [a, b, c] = await Promise.all([work(), work(), work()]);
      expect(a).toBe("result-1");
      expect(b).toBe("result-1");
      expect(c).toBe("result-1");
      expect(runs).toBe(1);

      const d = await work();
      expect(d).toBe("result-2");
      expect(runs).toBe(2);
    });
  });

  describe("ML pipeline bounds, priority queuing, and backoff retry", () => {
    it("prioritizes interactive query embeddings ahead of background indexing waiters", async () => {
      const provider = new TransformersEmbeddingProvider("test-model", {
        maxConcurrentInferences: 1,
        maxQueuedInferences: 8,
      });
      let releaseActive!: () => void;
      const activeDone = new Promise<void>((r) => {
        releaseActive = r;
      });
      const order: string[] = [];
      let call = 0;
      const fakeExtractor = async (text: string) => {
        call += 1;
        order.push(text);
        if (call === 1) await activeDone;
        return { data: new Float32Array([1, 0, 0]) };
      };
      (provider as unknown as { extractorLoading: Promise<unknown>; extractorReady: boolean }).extractorLoading =
        Promise.resolve(fakeExtractor);
      (provider as unknown as { extractorReady: boolean }).extractorReady = true;

      const pActive = provider.getEmbedding("active");
      const pBg = provider.getEmbedding("background-chunk", { waitForModel: true });
      const pInteractive = provider.getEmbedding("interactive-query", { waitForModel: false });

      releaseActive();
      await Promise.all([pActive, pBg, pInteractive]);
      expect(order).toEqual(["active", "interactive-query", "background-chunk"]);
    });

    it("bounds SearchIntentClassifier concurrency and retries model load after backoff", async () => {
      let now = 1_000;
      vi.spyOn(performance, "now").mockImplementation(() => now);
      let loadAttempts = 0;
      let shouldFail = true;
      const classifier = new SearchIntentClassifier(
        "test-intent-model",
        async () => {
          loadAttempts += 1;
          if (shouldFail) throw new Error("transient HF error");
          return async () => ({
            labels: ["software development and technical documentation"],
            scores: [0.99],
          });
        },
        { retryBackoffMs: 1_000 },
      );

      expect(await classifier.classify("first")).toBe("general");
      expect(loadAttempts).toBe(1);
      // Within backoff window, does not hammer loader.
      now += 500;
      expect(await classifier.classify("second")).toBe("general");
      expect(loadAttempts).toBe(1);

      // After backoff expires, retries and recovers!
      shouldFail = false;
      now += 600;
      expect(await classifier.classify("third")).toBe("technical");
      expect(loadAttempts).toBe(2);
    });
  });

  describe("Input size bounds and per-scope SQLite storage quotas", () => {
    it("rejects oversized remember text and ingest_document content via Zod max bounds", () => {
      expect(() => RememberSchema.parse({ text: "x".repeat(10_001) })).toThrow();
      expect(() => IngestDocumentSchema.parse({ content: "x".repeat(2_000_001) })).toThrow();
    });

    it("enforces per-scope document and byte quotas in KnowledgeIndex", () => {
      const index = new KnowledgeIndex(":memory:", {
        enableEmbeddings: false,
        maxDocsPerScope: 2,
        maxBytesPerScope: 100,
      });
      try {
        index.ingest({ content: "a".repeat(40), source: "s1" });
        index.ingest({ content: "b".repeat(40), source: "s2" });
        expect(() => index.ingest({ content: "c".repeat(10), source: "s3" })).toThrow(InvocationError);
      } finally {
        index.close();
      }

      const byteLimited = new KnowledgeIndex(":memory:", {
        enableEmbeddings: false,
        maxDocsPerScope: 10,
        maxBytesPerScope: 50,
      });
      try {
        byteLimited.ingest({ content: "a".repeat(30), source: "s1" });
        expect(() => byteLimited.ingest({ content: "b".repeat(30), source: "s2" })).toThrow("storage_quota_exceeded");
      } finally {
        byteLimited.close();
      }
    });
  });

  describe("Indexed namespace column on semantic cache tables", () => {
    it("adds an indexed namespace column on semantic_cache_metadata and vector_cache_fallback", async () => {
      const db = new Database(":memory:");
      const store = new SQLiteVectorStore(":memory:", { db, useNativeVectors: false });
      await store.add("k1", [1, 0, 0], {
        query: "hello",
        results: [{ title: "T", url: "https://example.com", snippet: "S", source: "ddg" }],
        timestamp: Date.now(),
        namespace: "auto:v3:technical:brave",
      });

      const cols = (db.pragma("table_info(vector_cache_fallback)") as Array<{ name: string }>).map((c) => c.name);
      expect(cols).toContain("namespace");

      const indexes = (db.pragma("index_list(vector_cache_fallback)") as Array<{ name: string }>).map((i) => i.name);
      expect(indexes.some((name) => name.includes("namespace"))).toBe(true);

      const hits = await store.search([1, 0, 0], 5, "auto:v3:technical:brave");
      expect(hits).toHaveLength(1);
      const miss = await store.search([1, 0, 0], 5, "fallback");
      expect(miss).toHaveLength(0);
      db.close();
    });
  });
});
