import { describe, expect, it, vi } from "vitest";
import type { SearchProvider } from "../providers/base.js";
import { runProviderBaseline } from "../eval/provider-benchmark.js";

const result = [{ title: "synthetic", url: "https://example.org", snippet: "test", source: "test" }];
const provider = (name: string, execute: SearchProvider["execute"]): SearchProvider => ({ name, execute });

describe("versioned provider reliability baseline", () => {
  it("excludes intentional pacing from attempt latency while retaining end-to-end waiting", async () => {
    vi.useFakeTimers();
    try {
      const report = await runProviderBaseline({
        providers: [
          provider("one", async () => {
            vi.advanceTimersByTime(10);
            return result;
          }),
        ],
        queries: [{ query: "test" }],
        mode: "isolated",
        repeats: 2,
        maxAttempts: 2,
        delayMs: 1500,
        sleep: async (ms) => {
          vi.advanceTimersByTime(ms);
        },
      });
      expect(report.attempts.map((row) => row.durationMs)).toEqual([10, 10]);
    } finally {
      vi.useRealTimers();
    }
  });
  it("separates empty recovery, error recovery, exhaustion and first/repeat use without publishing sensitive text", async () => {
    const secret = "Bearer SECRET https://user:password@example.org/?key=SECRET C:\\Users\\private";
    let calls = 0;
    const report = await runProviderBaseline({
      providers: [
        provider("first", async () => {
          if (calls++ === 0) return [];
          throw new Error(secret);
        }),
        provider("second", async () => result),
      ],
      queries: [{ query: secret }],
      mode: "fallback",
      repeats: 2,
      maxAttempts: 4,
      delayMs: 0,
    });
    expect(report.runs.map((run) => run.outcome)).toEqual(["recovered-empty", "recovered-error"]);
    expect(report.attempts.map((row) => row.phase)).toEqual(["first-use", "first-use", "repeat-use", "repeat-use"]);
    expect(report.attempts[2]?.error).toBe("provider-error");
    expect(
      report.attempts.every(
        (row) => Number.isFinite(Date.parse(row.startedAt)) && Number.isFinite(Date.parse(row.finishedAt)),
      ),
    ).toBe(true);
    expect(JSON.stringify(report)).not.toContain("SECRET");
    expect(JSON.stringify(report)).not.toContain("private");
    const empty = await runProviderBaseline({
      providers: [provider("none", async () => [])],
      queries: [{ query: "test" }],
      mode: "fallback",
      repeats: 1,
      maxAttempts: 1,
      delayMs: 0,
    });
    expect(empty.runs[0]?.outcome).toBe("empty");
  });

  it("rejects an insufficient attempt budget before any provider executes and preserves cooldown", async () => {
    const execute = vi.fn(async () => result);
    await expect(
      runProviderBaseline({
        providers: [provider("one", execute)],
        queries: [{ query: "a" }, { query: "b" }],
        mode: "isolated",
        repeats: 2,
        maxAttempts: 3,
        delayMs: 0,
      }),
    ).rejects.toThrow("budget");
    expect(execute).not.toHaveBeenCalled();
    const report = await runProviderBaseline({
      providers: [
        provider("one", async () => {
          throw new Error("HTTP 429 secret");
        }),
      ],
      queries: [{ query: "test" }],
      mode: "isolated",
      repeats: 6,
      maxAttempts: 6,
      delayMs: 0,
    });
    expect(report.attempts.at(-1)?.status).toBe("backoff");
    expect(report.runs.at(-1)?.outcome).toBe("unavailable");
  });

  it("paces all provider calls, keeps single concurrency and reports errors separately from valid empty outcomes", async () => {
    const sleep = vi.fn(async () => {});
    const report = await runProviderBaseline({
      providers: [
        provider("one", async () => []),
        provider("two", async () => {
          throw new Error("HTTP 403 url?token=secret");
        }),
      ],
      queries: [{ query: "test" }],
      mode: "isolated",
      repeats: 1,
      maxAttempts: 2,
      delayMs: 25,
      sleep,
    });
    expect(sleep).toHaveBeenCalledExactlyOnceWith(25);
    expect(report.summary.map((row) => [row.empty, row.error])).toEqual([
      [1, 0],
      [0, 1],
    ]);
    expect(report.runs.map((run) => run.outcome)).toEqual(["empty", "error"]);
    expect(report.concurrency).toBe(1);
  });
});
