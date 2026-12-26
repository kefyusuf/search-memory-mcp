import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { validateLiveBudget } from "./provider-benchmark-controls.mjs";

test("page diagnostics refuse implicit live access, oversized budgets and paid providers without echoing inputs", () => {
  for (const args of [
    [],
    ["--live", "--max-requests", "99"],
    ["--live", "--max-requests", "8"],
    ["--live", "--max-requests", "4", "--bing-controls", "--providers", "bing"],
    ["--live", "--max-requests", "8", "--bing-controls", "--providers", "duckduckgo"],
    ["--live", "--max-requests", "4", "--providers", "tavily-secret"],
    ["--dump", "C:/private/token-secret"],
  ]) {
    const run = spawnSync(
      process.execPath,
      [fileURLToPath(new URL("./diagnose-provider-pages.mjs", import.meta.url)), ...args],
      { encoding: "utf8" },
    );
    assert.equal(run.status, 1);
    assert.match(run.stderr, /Provider page diagnostics refused or failed/);
    assert.doesNotMatch(run.stdout + run.stderr, /token-secret|tavily-secret|C:\/private/);
  }
});

test("CLI fails before build/network and never echoes secret-bearing arguments or paths", () => {
  for (const args of [
    [],
    ["--live", "--max-requests", "999"],
    ["--dump", "C:/private/token-secret"],
    ["--live", "--max-requests", "4"],
  ]) {
    const run = spawnSync(
      process.execPath,
      [fileURLToPath(new URL("./benchmark-providers.mjs", import.meta.url)), ...args],
      {
        encoding: "utf8",
        env: { ...process.env, SEARCH_PROVIDERS: "tavily", TAVILY_API_KEY: "token-secret" },
      },
    );
    assert.equal(run.status, 1);
    assert.match(run.stderr, /Provider benchmark failed/);
    assert.doesNotMatch(run.stdout + run.stderr, /token-secret|C:\/private/);
  }
});

test("live benchmarks require explicit bounded requests and paid credentials/cap before execution", () => {
  const input = { live: true, maxRequests: 4, concurrency: 1, delayMs: 1500, providers: ["bing"], env: {} };
  assert.throws(() => validateLiveBudget({ ...input, live: false }));
  for (const maxRequests of [0, -1, NaN, Infinity, 101, 1.5])
    assert.throws(() => validateLiveBudget({ ...input, maxRequests }));
  assert.throws(() => validateLiveBudget({ ...input, concurrency: 2 }));
  assert.throws(() => validateLiveBudget({ ...input, providers: ["brave"], env: { BRAVE_SEARCH_API_KEY: "secret" } }));
  assert.throws(() => validateLiveBudget({ ...input, providers: ["unknown"] }));
  assert.throws(() => validateLiveBudget({ ...input, providers: ["tavily"], spendCapUsd: 1, paidRequestUsd: 0.1 }));
  assert.throws(() =>
    validateLiveBudget({
      ...input,
      providers: ["tavily"],
      env: { TAVILY_API_KEY: "secret" },
      spendCapUsd: 0.3,
      paidRequestUsd: 0.1,
    }),
  );
  assert.equal(validateLiveBudget(input).paidUpperBoundUsd, 0);
  assert.equal(
    validateLiveBudget({
      ...input,
      providers: ["tavily"],
      env: { TAVILY_API_KEY: "secret" },
      spendCapUsd: 1,
      paidRequestUsd: 0.1,
    }).paidUpperBoundUsd,
    0.4,
  );
});
