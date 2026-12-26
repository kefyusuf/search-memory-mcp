import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_EMBEDDING_IDENTITY,
  LEGACY_EMBEDDING_IDENTITY,
  MODEL_MANIFEST,
  resolveModelRevision,
} from "../cache/model-manifest.js";
import { SemanticCache } from "../cache/semantic-cache.js";
import { SQLiteVectorStore } from "../cache/sqlite-store.js";
import type { IEmbeddingProvider } from "../cache/types.js";
import { KnowledgeIndex } from "../knowledge/index-store.js";
import { OPUS_MT_REGISTRY } from "../cache/crosslingual.js";
import { openSharedSqlite, closeSharedSqlite } from "../storage/sqlite-handle.js";

function syntheticProvider(identity: string, vector: number[]): IEmbeddingProvider {
  return {
    embeddingIdentity: identity,
    getEmbedding: async () => [...vector],
    isAvailable: () => true,
  };
}

function unitVector(dim: number, hotIndex: number): number[] {
  const vec = new Array<number>(dim).fill(0);
  vec[hotIndex] = 1;
  return vec;
}

describe("model artifact manifest (#208)", () => {
  it("pins every model advertised by the existing translation registry", () => {
    for (const repo of Object.values(OPUS_MT_REGISTRY)) {
      expect(resolveModelRevision(repo), `Missing immutable revision for ${repo}`).toMatch(/^[0-9a-f]{40}$/);
    }
  });
  it("pins every runtime model to an immutable 40-char commit SHA with required artifacts", () => {
    expect(MODEL_MANIFEST.length).toBeGreaterThanOrEqual(12);
    for (const entry of MODEL_MANIFEST) {
      expect(entry.repo).toMatch(/^[^/]+\/[^/]+$/);
      expect(entry.revision).toMatch(/^[0-9a-f]{40}$/);
      expect(entry.requiredArtifacts).toContain("config.json");
      expect(entry.requiredArtifacts).toContain("tokenizer.json");
      expect(entry.requiredArtifacts.some((artifact) => artifact.endsWith(".onnx"))).toBe(true);
    }
    expect(DEFAULT_EMBEDDING_IDENTITY).toContain("@");
    expect(resolveModelRevision(MODEL_MANIFEST[0].repo)).toBe(MODEL_MANIFEST[0].revision);
    expect(resolveModelRevision("custom/unknown-model")).toBeUndefined();
  });
});

describe("persisted embedding identity isolation (#208)", () => {
  it("never matches semantic cache vectors from a different embedding identity or legacy unidentified rows", async () => {
    const dir = mkdtempSync(join(tmpdir(), "model-id-cache-"));
    const dbPath = join(dir, "cache.db");
    const identicalVec = unitVector(384, 3);

    try {
      const storeA = new SQLiteVectorStore(dbPath, { useNativeVectors: false });
      const cacheA = new SemanticCache(syntheticProvider("model/a@1111111:mean:norm:384", identicalVec), storeA, 0.75);
      await cacheA.set("postgres pooling", [
        { title: "PgBouncer", url: "https://a.example", snippet: "s", source: "m" },
      ]);

      // Same identity hits across restart.
      storeA.close();
      const storeA2 = new SQLiteVectorStore(dbPath, { useNativeVectors: false });
      const cacheA2 = new SemanticCache(
        syntheticProvider("model/a@1111111:mean:norm:384", identicalVec),
        storeA2,
        0.75,
      );
      const sameHit = await cacheA2.get("postgres pooling");
      expect(sameHit).not.toBeNull();
      expect(sameHit?.[0].url).toBe("https://a.example");
      storeA2.close();

      // Different identity with identical 384-dim vector must NOT match.
      const storeB = new SQLiteVectorStore(dbPath, { useNativeVectors: false });
      const cacheB = new SemanticCache(syntheticProvider("model/b@2222222:mean:norm:384", identicalVec), storeB, 0.75);
      const crossHit = await cacheB.get("postgres pooling");
      expect(crossHit).toBeNull();

      // Legacy/unidentified row must NOT match either.
      const db = openSharedSqlite(dbPath);
      db.prepare("UPDATE semantic_cache_metadata SET embedding_identity = ?").run(LEGACY_EMBEDDING_IDENTITY);
      db.prepare("UPDATE vector_cache_fallback SET embedding_identity = ?").run(LEGACY_EMBEDDING_IDENTITY);
      closeSharedSqlite(db);

      const legacyHit = await cacheB.get("postgres pooling");
      expect(legacyHit).toBeNull();
      storeB.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("preserves documents and FTS5 lexical fallback when knowledge vector identity changes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "model-id-knowledge-"));
    const dbPath = join(dir, "knowledge.db");
    const identicalVec = unitVector(384, 7);

    try {
      const idxA = new KnowledgeIndex(dbPath, {
        enableEmbeddings: true,
        embeddingIdentity: "model/a@1111111:mean:norm:384",
        embeddingProvider: {
          getEmbedding: async () => identicalVec,
          isAvailable: () => true,
        } as never,
      });
      idxA.ingest({
        title: "PostgreSQL Advisory Locks",
        source: "docs/pg.md",
        content: "PostgreSQL advisory locks serialize concurrent schema migrations safely.",
      });
      await idxA.flush();
      idxA.close();

      // Reopen with a different embedding identity (rollback or upgrade).
      const idxB = new KnowledgeIndex(dbPath, {
        enableEmbeddings: true,
        embeddingIdentity: "model/b@2222222:mean:norm:384",
        embeddingProvider: {
          getEmbedding: async () => identicalVec,
          isAvailable: () => true,
        } as never,
      });
      // Document is preserved and still searchable via FTS5 lexical fallback.
      expect(idxB.getStats().docCount).toBe(1);
      const lexicalHits = await idxB.search("advisory locks migrations", 5, {
        embed: async () => identicalVec,
      });
      expect(lexicalHits.length).toBeGreaterThan(0);
      expect(lexicalHits[0].source).toBe("docs/pg.md");
      // Pure vector query (no lexical overlap) must NOT match model/a's vector space.
      const vectorOnlyHits = await idxB.search("zzzzunlikelytoken", 5, {
        embed: async () => identicalVec,
      });
      expect(vectorOnlyHits).toEqual([]);
      idxB.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
