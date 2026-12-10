import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const { failVecLoad } = vi.hoisted(() => ({ failVecLoad: { value: false } }));

vi.mock("sqlite-vec", async (importOriginal) => {
  const actual = await importOriginal<typeof import("sqlite-vec")>();
  return {
    ...actual,
    load: (db: Parameters<typeof actual.load>[0]) => {
      if (failVecLoad.value) {
        throw new Error("sqlite-vec binary unavailable on this platform");
      }
      return actual.load(db);
    },
  };
});

import { SQLiteVectorStore } from "../cache/sqlite-store.js";
import { KnowledgeIndex } from "../knowledge/index-store.js";

describe("sqlite-vec load failure degradation", () => {
  const dirs: string[] = [];

  afterEach(() => {
    failVecLoad.value = false;
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps getStats, listDocs, deleteDoc, and vector clear working when a DB has existing vec tables but sqlite-vec cannot load", () => {
    const dir = mkdtempSync(join(tmpdir(), "smm-vec-fail-"));
    dirs.push(dir);
    const dbPath = join(dir, "knowledge.db");

    // Step 1: create DB on a machine WITH sqlite-vec enabled so vec tables exist.
    failVecLoad.value = false;
    const initialKnowledge = new KnowledgeIndex(dbPath, { enableEmbeddings: true });
    const doc = initialKnowledge.ingest({
      title: "Persisted Doc",
      source: "persisted.md",
      content: "Persisted content with vec tables already created.",
    });
    initialKnowledge.close();

    const initialStore = new SQLiteVectorStore(dbPath);
    initialStore.close();

    // Step 2: reopen the same DB when sqlite-vec fails to load (e.g. unsupported arch).
    failVecLoad.value = true;
    const warn = vi.spyOn(console, "error").mockImplementation(() => {});
    const reopenedKnowledge = new KnowledgeIndex(dbPath, { enableEmbeddings: false });
    const reopenedStore = new SQLiteVectorStore(dbPath);
    try {
      expect(reopenedKnowledge.listDocs()).toHaveLength(1);
      expect(reopenedKnowledge.getStats()).toMatchObject({ docCount: 1, vectorCount: 0 });
      expect(reopenedKnowledge.deleteDoc(doc.id)).toBe(true);
      expect(reopenedKnowledge.getStats().docCount).toBe(0);
      expect(() => reopenedStore.clear()).not.toThrow();
      // Logs the sqlite-vec fallback warning once per handle rather than throwing or spamming.
      const vecWarnings = warn.mock.calls.filter(([msg]) => String(msg).includes("sqlite-vec unavailable"));
      expect(vecWarnings).toHaveLength(2);
    } finally {
      reopenedKnowledge.close();
      reopenedStore.close();
      warn.mockRestore();
    }
  });
});
