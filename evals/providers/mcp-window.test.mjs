import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  allowance,
  checkStart,
  compare,
  inspect,
  metrics,
  order,
  panel,
  parseInvocation,
  sequence,
  snapshot,
} from "./mcp-window.mjs";

const start = Date.parse("2026-12-30T04:00:00Z");
const iso = (ms) => new Date(start + ms).toISOString();
const attempt = (provider, status, transportAttempts = 1) => ({
  provider,
  status,
  durationMs: 200,
  resultCount: status === "ok" ? 10 : 0,
  ...(transportAttempts ? { phaseTimings: { transportAttempts } } : {}),
});
const hit = (id, ms = 200, source = "bing") => ({
  id,
  ms,
  challenge: false,
  cache: "miss",
  count: 5,
  source,
  trial: source === "marginalia",
  attempts: [attempt("duckduckgo", "backoff", 0), attempt(source, "ok")],
  network: { requests: 1, rejected: 0, failures: 0, peakConcurrency: 1 },
});
const report = (slot) => ({
  ...snapshot(slot),
  startedAt: iso(0),
  finishedAt: iso(90000),
  rows: sequence(slot).map(({ id }, i) => ({ ...hit(id), startedAt: iso(i * 5500) })),
});

test("both builds see the same 16 unique queries and alternate which language gets even positions", () => {
  assert.equal(panel.length, 16);
  assert.equal(new Set(panel.map((q) => q.query)).size, 16);
  assert.deepEqual(order, ["before", "after", "after", "before", "after", "before", "before", "after"]);
  for (const [i, language] of ["tr", "en", "tr", "en"].entries()) {
    const run = sequence(i * 2);
    assert.deepEqual(run, sequence(i * 2 + 1));
    assert.deepEqual(
      run.filter((_, j) => j % 2).map((q) => q.locale),
      Array(8).fill(language),
    );
    assert.equal(new Set(run.map((q) => q.id)).size, 16);
  }
  assert.throws(() => sequence(8));
});

test("separate sessions and prevent early, duplicate or reordered slots", () => {
  const a = report(0);
  const b = { ...report(1), startedAt: iso(210000), finishedAt: iso(300000) };
  assert.throws(() => checkStart([a], 1, start + 209999));
  checkStart([a], 1, start + 210000);
  assert.throws(() => checkStart([a, b], 2, start + 4 * 3600000 - 1));
  checkStart([a, b], 2, start + 4 * 3600000);
  assert.throws(() => checkStart([b, a], 2, start + 4 * 3600000));
  assert.throws(() => checkStart([a], 0, start + 4 * 3600000));
});

test("never reset the process ceiling and keep a fixed per-call limit", () => {
  assert.equal(allowance(0), 6);
  assert.equal(allowance(29), 6);
  assert.equal(allowance(30), 5);
  assert.equal(allowance(35), 0);
  assert.throws(() => allowance(-1));
  assert.throws(() => allowance(36));
});

test("validate build, ordering, timing, source and network accounting", () => {
  const good = report(1);
  assert.equal(inspect(good).length, 16);
  for (const mutate of [
    (r) => {
      r.build = "other";
    },
    (r) => {
      r.arm = "before";
    },
    (r) => {
      r.corpus = "other";
    },
    (r) => r.rows.pop(),
    (r) => r.rows.reverse(),
    (r) => {
      r.rows[1].startedAt = iso(5000);
    },
    (r) => {
      r.rows[2].source = "marginalia";
    },
    (r) => {
      r.rows[0].network.requests = 2;
    },
    (r) => {
      r.rows[0].network.peakConcurrency = 2;
    },
    (r) => {
      r.rows[1].ms = -1;
    },
    (r) => {
      r.rows[0].attempts[0].provider = "unknown";
    },
    (r) => {
      for (const row of r.rows) {
        row.network.requests = 3;
        row.attempts[1].phaseTimings.transportAttempts = 3;
      }
    },
  ]) {
    const bad = structuredClone(good);
    mutate(bad);
    assert.throws(() => inspect(bad));
  }
});

test("strict success includes a result and excludes exactly five seconds, errors and fast empties", () => {
  const missing = { ...hit("q003", 50), count: 0, source: null, error: "tool", attempts: [attempt("bing", "empty")] };
  const m = metrics([hit("q001", 4999.999), hit("q002", 5000), missing]);
  assert.deepEqual(
    [m.n, m.hits, m.strict, m.p95, m.max, m.bingCalls, m.bingWins, m.bingItems],
    [3, 2, 1, 5000, 5000, 3, 2, 10],
  );
  assert.equal(metrics([missing]).strict, 0);
});

test("separate provider execution, retry hops, fresh trials, cache, backoff and continuations", () => {
  const saved = hit("q001", 1200, "marginalia");
  const rescued = hit("q002", 1800, "marginalia");
  rescued.attempts.splice(1, 0, attempt("marginalia", "deferred"), attempt("bing", "empty", 2));
  rescued.attempts[2].phaseTimings.emptyRetries = 1;
  rescued.attempts[3].resumed = true;
  const skipped = hit("q003", 110, "marginalia");
  skipped.trial = false;
  skipped.attempts.splice(1, 0, attempt("bing", "backoff", 0));
  const cached = hit("q004");
  cached.attempts.splice(1, 0, { ...attempt("marginalia", "empty", 0), cachedEmpty: true });
  const m = metrics([saved, rescued, skipped, cached]);
  assert.deepEqual(
    [m.trials, m.avoided, m.bingCalls, m.bingWins, m.retries, m.marginaliaCalls, m.marginaliaWins],
    [2, 1, 2, 1, 1, 3, 3],
  );
});

test("match by window and query instead of position, keep changes in both directions", () => {
  const missing = { ...hit("q002", 70), count: 0, source: null, error: "tool", attempts: [attempt("bing", "empty")] };
  const a = [hit("q001"), missing].map((row) => ({ ...row, window: 1 }));
  const b = [hit("q002", 200, "marginalia"), hit("q001", 5500)].map((row) => ({ ...row, window: 1 }));
  const diff = compare(a, b);
  assert.deepEqual(
    [diff.strictGained, diff.strictLost, diff.gained, diff.lost, diff.bingAvoided, diff.bingAdded],
    [1, 1, 1, 0, 1, 0],
  );
  assert.throws(() => compare(a, [b[0], b[0]]));
  assert.throws(() => compare(a, [{ ...b[0], window: 2 }, b[1]]));
});
test("the client requires an explicit mode and a slot in the fixed schedule before connecting", () => {
  for (const args of [
    [],
    ["0"],
    ["--live", "8"],
    ["--live", "0", "unexpected"],
    ["--dry-run", "-1"],
    ["--live", "00"],
    ["--live", "0", "server"],
  ]) {
    assert.throws(() => parseInvocation(args), /Expected --live or --dry-run/);
  }
  assert.deepEqual(parseInvocation(["--live", "0"]), { live: true, fixture: false, server: false, slot: 0 });
  assert.deepEqual(parseInvocation(["--dry-run", "7"]), { live: false, fixture: false, server: false, slot: 7 });
  assert.deepEqual(parseInvocation(["--live", "0", "server"], true), {
    live: true,
    fixture: false,
    server: true,
    slot: 0,
  });
  assert.deepEqual(parseInvocation(["priority-server", "1", "0"], true), {
    live: false,
    fixture: true,
    server: true,
    slot: 0,
  });
  assert.throws(() => parseInvocation(["--live", "0"], true));
});

test("reject unsanitized, spurious trial or unaccounted error rows", () => {
  for (const change of [
    (r) => {
      r.title = "private result";
    },
    (r) => {
      r.challenge = true;
    },
    (r) => {
      r.trial = true;
    },
    (r) => {
      r.attempts[1].error = "private failure";
    },
    (r) => {
      r.network.url = "https://example.org";
    },
    (r) => {
      r.attempts[1].phaseTimings.unexpected = 123;
    },
    (r) => {
      r.count = 0;
      r.source = null;
      r.error = "budget";
    },
  ]) {
    const bad = report(0);
    change(bad.rows[0]);
    assert.throws(() => inspect(bad));
  }
});

test("preserve budget denials, tool failure and all remaining calls after exhausting 35 admissions", () => {
  const exhausted = report(1);
  for (const [i, row] of exhausted.rows.entries()) {
    const requests = i < 5 ? 6 : i === 5 ? 5 : 0;
    Object.assign(row, {
      count: 0,
      source: null,
      cache: null,
      error: requests ? "tool" : "budget",
      network: { requests, rejected: i === 5 ? 1 : 0, failures: requests, peakConcurrency: requests ? 1 : 0 },
      attempts: requests ? [attempt("bing", "error", requests)] : [],
    });
  }
  const m = metrics(inspect(exhausted));
  assert.deepEqual(
    [m.n, m.strict, m.bingCalls, m.admissions, m.rejected, m.failures, m.exhausted],
    [16, 0, 6, 35, 1, 35, 10],
  );
});

test("count a deferred trial once and distinguish its continuation from backoff", () => {
  const resumed = hit("q001", 1500, "marginalia");
  resumed.attempts[1].resumed = true;
  resumed.attempts.splice(1, 0, attempt("marginalia", "deferred"), attempt("bing", "empty"));
  const skipped = hit("q002");
  skipped.attempts.splice(1, 0, attempt("marginalia", "backoff", 0));
  const m = metrics([resumed, skipped]);
  assert.deepEqual(m.trialOutcomes, { deferred: 1 });
  assert.deepEqual([m.marginaliaBackoff, m.marginaliaHops, m.avoided, m.resumed], [1, 2, 0, 1]);
});

test("offline replay keeps session setup outside call time and accounts for the evening backoff", () => {
  const replay = fileURLToPath(new URL("./mcp-window.mjs", import.meta.url));
  const { sessions, overall, windows, misses } = JSON.parse(
    execFileSync(process.execPath, [replay], { encoding: "utf8" }),
  );
  assert.equal(sessions.length, 8);
  assert.equal(sessions[2].firstId, "q002");
  assert.equal(sessions[2].setupMs, 30660);
  assert.equal(sessions[2].firstCallMs, 833.989);
  assert.equal(sessions[2].betweenCallsMs, 78240);
  assert.equal(overall.before.n, 64);
  assert.equal(overall.after.n, 64);
  assert.deepEqual(overall.after.trialOutcomes, { ok: 14, empty: 7, error: 3, deferred: 2 });
  assert.equal(overall.after.marginaliaHops, 42);
  assert.equal(windows[3].after.marginaliaBackoff, 12);
  assert.equal(windows[3].after.marginaliaCalls, 2);
  assert.equal(windows[3].after.bingWins, 16);
  assert.deepEqual([overall.paired.faster, overall.paired.slower, overall.paired.slowerTrials], [14, 50, 26]);
  assert.deepEqual(misses, []);
});

test("counts a backup DNS check separately from sequential transport admissions", () => {
  const sample = report(1);
  const row = sample.rows[0];
  const first = attempt("bing", "error");
  first.phaseTimings.fallbackDnsStarts = first.phaseTimings.ddgDnsDeferrals = 1;
  const last = attempt("marginalia", "ok");
  last.phaseTimings.fallbackDnsUses = 1;
  row.attempts = [first, last];
  row.source = "marginalia";
  row.network.requests = 2;
  row.network.failures = 1;
  const rows = inspect(sample);
  assert.equal(rows[0].network.requests, 2);
  assert.equal(rows[0].attempts[0].phaseTimings.fallbackDnsStarts, 1);
  for (const field of ["fallbackDnsStarts", "ddgDnsDeferrals"]) {
    first.phaseTimings[field] = 0.5;
    assert.throws(() => inspect(sample));
    first.phaseTimings[field] = 1;
  }
  last.phaseTimings.fallbackDnsUses = -1;
  assert.throws(() => inspect(sample));
});
