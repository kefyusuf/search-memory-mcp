import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { compare, summarize } from "./dns-window-analysis.mjs";

export const builds = {
  before: {
    commit: "460cb93fc71f8a01e7de0b3dd6aa612a8ef8db9b",
    build: "bdb9ff6ef0d80d23ed5f836872b7e66a52ba3f02049c617beacfe6b6f14c5cbd",
  },
  after: {
    commit: "179b80ad873f6e4c62e3fd1703d0aa1f8dc1dc20",
    build: "d8d9e4a28e99afbf11bf50590449bd4ed80c0908df77ebd16d79d5b03ed79069",
  },
};
export const order = ["before", "after", "after", "before", "after", "before", "before", "after"];
export const probeIndex = (slot) => [4, 8, 0, 9][Math.floor(slot / 2)];
export const corpus = "68cba780ef8de2d3e418986f0cdaef83b83a4e00ec1fd357e7f75b323e0c5c25";
export const file = (i) => new URL(`./bing-window-${i}.json`, import.meta.url);
export const read = (i) => JSON.parse(readFileSync(file(i), "utf8"));
export const id = (i) => `q${String(i + 1).padStart(3, "0")}`;

export function checkStart(previous, start) {
  const i = previous.length;
  if (i) assert(start - Date.parse(previous.at(-1).finishedAt) >= 120000, "Two minutes between processes");
  if (i > 0 && i % 2 === 0)
    assert(start - Date.parse(previous[i - 2].startedAt) >= 1800000, "Half hour between windows");
}

export function verifySchedule(reports) {
  assert.equal(reports.length, order.length);
  for (const [i, r] of reports.entries()) {
    assert.equal(r.slot, i);
    assert.equal(r.arm, order[i]);
    const start = Date.parse(r.startedAt);
    assert(Date.parse(r.finishedAt) >= start);
    checkStart(reports.slice(0, i), start);
  }
}

function checkNetwork(network, limit) {
  assert(Number.isSafeInteger(network.requests) && network.requests > 0 && network.requests <= limit);
  assert.equal(network.peakConcurrency, 1);
  assert(Number.isSafeInteger(network.rejected) && network.rejected >= 0);
}

function attachTimers(rows, events, arm) {
  let index = 0;
  return rows.map((row, i) => {
    const { attempts } = row;
    assert(attempts.length > 0);
    for (const a of attempts) {
      assert(["duckduckgo", "bing", "marginalia"].includes(a.provider));
      assert(Number.isInteger(a.resultCount) && a.resultCount >= 0 && (a.status === "ok") === a.resultCount > 0);
    }
    assert.equal(
      attempts.reduce((n, a) => n + a.resultCount, 0),
      row.resultCount,
    );
    assert(attempts.filter((a) => a.status === "ok").length <= 1);
    const called = attempts.filter((a) => a.provider === "bing" && a.status !== "backoff" && !a.cachedEmpty);
    assert(called.length <= 1);
    const bing = called.length ? events[index++] : undefined;
    if (called.length) {
      assert.equal(bing.queryId, row.queryId);
      assert.equal(bing.provider, "bing");
      assert.equal(bing.timers[0], 15000);
      const first = bing.timers[1];
      assert(Number.isSafeInteger(first) && first > 0);
      if (!bing.ready) {
        assert.equal(bing.hint, "last-source");
        assert.equal(first, 15000);
      } else {
        assert(["normal", "dns-pressure", "recent-success"].includes(bing.hint));
        if (arm === "before") assert.equal(bing.hint, "normal");
        if (bing.hint === "recent-success") {
          const prior = rows
            .slice(0, i)
            .flatMap((r) => r.attempts)
            .findLast(
              (a) => a.provider === "marginalia" && !a.cachedEmpty && !["backoff", "deferred"].includes(a.status),
            );
          assert.equal(prior?.status, "ok");
        }
        if (bing.hint === "dns-pressure")
          assert(attempts.some((a) => a.provider === "duckduckgo" && a.phaseTimings?.validationTimeouts > 0));
        const [min, max] =
          bing.hint === "recent-success" ? [1800, 2800] : [2000, bing.hint === "dns-pressure" ? 4400 : 3100];
        assert(first >= min && first <= max);
      }
    }
    if (i === rows.length - 1) assert.equal(index, events.length);
    return { ...row, bing };
  });
}

export function inspectPanel(report) {
  const { slot, arm, attempts, runs, diagnostic } = report;
  assert.equal(arm, order[slot]);
  assert.equal(report.commit, builds[arm].commit);
  assert.equal(report.build, builds[arm].build);
  assert.equal(report.corpus, corpus);
  assert.equal(report.node, "v24.22.0");
  assert.deepEqual(
    [report.mode, report.repeats, report.delayMs, report.concurrency, report.maxAttempts],
    ["fallback", 1, 1500, 1, 30],
  );
  checkNetwork(report.network, 30);
  assert.equal(runs.length, 10);
  const rows = runs.map((r, i) => {
    assert.equal(r.queryId, id(i));
    assert.equal(r.repetition, 1);
    assert(r.durationMs >= r.pacingMs && r.pacingMs >= 0);
    assert.equal(r.durationMs - r.pacingMs, r.durationMsExcludingPacing);
    assert(Date.parse(r.startedAt) >= Date.parse(i ? runs[i - 1].finishedAt : report.startedAt));
    assert(
      Date.parse(r.finishedAt) >= Date.parse(r.startedAt) && Date.parse(r.finishedAt) <= Date.parse(report.finishedAt),
    );
    return { ...r, attempts: attempts.filter((a) => a.queryId === r.queryId) };
  });
  assert.deepEqual(
    rows.flatMap((r) => r.attempts),
    attempts,
  );
  const touched = attempts.some((a) => a.provider === "marginalia");
  assert.equal(diagnostic === null, touched);
  if (diagnostic) {
    checkNetwork(diagnostic.network, 5);
    const checks = attachTimers(diagnostic.runs, diagnostic.bing, arm);
    const warm = checks[0];
    assert.equal(warm.queryId, id(probeIndex(slot)));
    assert.deepEqual(
      warm.attempts.map((a) => a.provider),
      ["marginalia"],
    );
    assert.equal(checks.length, warm.resultCount > 0 ? 2 : 1);
    if (checks.length === 2) {
      assert.equal(checks[1].queryId, "q002");
      assert.equal(checks[1].attempts[0].provider, "bing");
      assert.equal(checks[1].bing.hint, arm === "before" ? "normal" : "recent-success");
    }
  }
  return attachTimers(rows, report.bing, arm);
}

export function metrics(rows) {
  const calls = rows.filter((r) => r.bing);
  const hint = (name) => calls.filter((r) => r.bing.hint === name).length;
  return {
    ...summarize(rows),
    bingCalls: calls.length,
    bingWins: rows.filter((r) => r.attempts.some((a) => a.provider === "bing" && a.status === "ok")).length,
    recent: hint("recent-success"),
    pressure: hint("dns-pressure"),
    normal: hint("normal"),
    last: hint("last-source"),
    firstTimers: [...new Set(calls.map((r) => r.bing.timers[1]))].sort((a, b) => a - b),
    timeouts: calls.filter((r) => r.bing.timeout).length,
    retries: rows.flatMap((r) => r.attempts).filter((a) => a.provider === "bing" && a.phaseTimings?.emptyRetries > 0)
      .length,
  };
}

export function compareWindows(reports) {
  verifySchedule(reports);
  const arms = { before: [], after: [] };
  for (const report of reports) arms[report.arm].push(...inspectPanel(report));
  const describe = (rows) => {
    const { median, p95, max } = summarize(rows.map((r) => ({ ...r, durationMs: r.durationMsExcludingPacing })));
    return { ...metrics(rows), adjustedMs: { median, p95, max } };
  };
  const winner = (r) => r.attempts.find((a) => a.status === "ok")?.provider;
  const paired = { faster: 0, slower: 0, tied: 0, sourceChanges: 0, itemChanges: [] };
  for (const [i, before] of arms.before.entries()) {
    const after = arms.after[i];
    assert.equal(before.queryId, after.queryId);
    const delta = after.durationMs - before.durationMs;
    paired[delta < 0 ? "faster" : delta > 0 ? "slower" : "tied"]++;
    if (before.resultCount && after.resultCount && winner(before) !== winner(after)) paired.sourceChanges++;
    if (before.resultCount !== after.resultCount) {
      paired.itemChanges.push({
        window: Math.floor(i / reports[0].runs.length) + 1,
        queryId: before.queryId,
        before: before.resultCount,
        after: after.resultCount,
      });
    }
  }
  return {
    before: describe(arms.before),
    after: describe(arms.after),
    changes: compare(arms.before, arms.after),
    paired,
  };
}

if (import.meta.main) {
  const reports = order.map((_, i) => read(i));
  const result = compareWindows(reports);
  for (const r of reports) {
    const rows = inspectPanel(r);
    console.log(r.slot, r.arm, r.startedAt, r.network.requests, JSON.stringify(metrics(rows)));
    for (const row of rows)
      if (!row.resultCount || row.durationMs >= 5000 || row.bing?.hint !== "normal")
        console.log(
          row.queryId,
          row.durationMs,
          row.pacingMs,
          row.bing?.hint,
          row.bing?.timers,
          row.attempts.map((a) => [a.provider, a.status, a.durationMs]),
        );
    if (r.diagnostic)
      console.log(
        "Diagnostic",
        r.diagnostic.network.requests,
        r.diagnostic.runs.map((row) => [row.queryId, row.resultCount, row.durationMs]),
        r.diagnostic.bing,
      );
  }
  console.log(JSON.stringify(result, null, 2));
}
