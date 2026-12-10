import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(import.meta.dirname, "..", "..");

describe("eval scripts and datasets (#197)", () => {
  it("evals/retrieval/cases.jsonl has at least 30 cases including multi-relevant-doc cases", () => {
    const raw = readFileSync(join(ROOT, "evals", "retrieval", "cases.jsonl"), "utf8");
    const rows = raw
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { query: string; relevant_sources: string[]; docs: unknown[] });

    expect(rows.length).toBeGreaterThanOrEqual(30);
    expect(rows.some((row) => row.relevant_sources.length >= 2)).toBe(true);
  });

  it("eval-quality reports bySplit separately and omits dead undefined fields", () => {
    const dir = mkdtempSync(join(tmpdir(), "eval-quality-test-"));
    const outPath = join(dir, "report.json");
    try {
      execFileSync(process.execPath, [join(ROOT, "scripts", "eval-quality.mjs"), "--json", outPath], {
        cwd: ROOT,
        encoding: "utf8",
      });
      const report = JSON.parse(readFileSync(outPath, "utf8")) as {
        bySplit?: Record<string, { count: number; ndcgAt5: number; mrr: number; recallAt5: number }>;
        perQuery: Array<Record<string, unknown>>;
      };
      expect(report.bySplit).toBeDefined();
      expect(report.bySplit?.tuning?.count).toBeGreaterThan(0);
      expect(report.bySplit?.test?.count).toBeGreaterThan(0);
      expect(report.bySplit?.test?.ndcgAt5).toBeGreaterThanOrEqual(0.9);
      for (const entry of report.perQuery) {
        expect("recallAt5" in entry).toBe(false);
        expect("reciprocalRank" in entry).toBe(false);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("eval-retrieval fails with exit code 1 when a metric floor is violated", () => {
    let failed = false;
    try {
      execFileSync(process.execPath, [join(ROOT, "scripts", "eval-retrieval.mjs"), "--min-mrr", "1.1"], {
        cwd: ROOT,
        encoding: "utf8",
        stdio: "pipe",
      });
    } catch (error) {
      failed = true;
      const execErr = error as { status?: number; stderr?: string };
      expect(execErr.status).toBe(1);
      expect(execErr.stderr).toContain("Retrieval eval gate FAILED");
    }
    expect(failed).toBe(true);
  });
});
