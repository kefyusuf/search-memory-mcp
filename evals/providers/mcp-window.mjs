import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

export const builds = {
  before: {
    commit: "46ea0ae8986716ee8a26ffce82f5950be3a18eec",
    build: "d8d9e4a28e99afbf11bf50590449bd4ed80c0908df77ebd16d79d5b03ed79069",
  },
  after: {
    commit: "feba802cab7e0b3325d4412935bf9b87c293cbf9",
    build: "e9e28a8fec55fd98106c8bec2dd824ca7f081ab51a7b04b2c78f109667b6e48c",
  },
};
export const order = ["before", "after", "after", "before", "after", "before", "before", "after"];
export const perProcess = 35;
export const delayMs = 5200;
export const corpus = "844a6b8261e975f2aa5b027f1e97fd6dea807909070829c9719bd6e05da09a33";
export const receipt = (slot) => new URL(`./mcp-window-${slot}.jsonl`, import.meta.url);
const readLines = (path) =>
  readFileSync(path, "utf8")
    .trim()
    .split(/\r?\n/)
    .map((line) => JSON.parse(line));
const more = readLines(new URL("./queries-p1-04-50.jsonl", import.meta.url));
const original = readLines(new URL("./wider-repeat-v1.jsonl", import.meta.url));
const general = readLines(new URL("./queries.jsonl", import.meta.url))[8];
export const panel = [...original, more[29], more[27], more[40], more[38], general, more[48]].map((q, i) => ({
  id: `q${String(i + 1).padStart(3, "0")}`,
  locale: q.locale ?? "en",
  query: q.query,
  intent: q.intent,
}));
assert.equal(createHash("sha256").update(JSON.stringify(panel)).digest("hex"), corpus);

export function parseInvocation(args, child = false) {
  const live = args[0] === "--live";
  const fixture = child && args[0] === "priority-server" && args[1] === "1";
  const server = child && (fixture || (live && args[2] === "server")) && args.length === 3;
  const client = !child && (live || args[0] === "--dry-run") && args.length === 2;
  const slot = fixture ? args[2] : args[1];
  assert((server || client) && /^[0-7]$/.test(slot), "Expected --live or --dry-run SLOT (0..7)");
  return { live, fixture, server, slot: Number(slot) };
}

export function snapshot(slot) {
  const arm = order[slot];
  assert(arm && Number.isInteger(slot));
  return { slot, arm, ...builds[arm], corpus, node: "v24.22.0", delayMs, perProcess };
}
// Reversing the panel and swapping each adjacent pair balances early positions
// and avoids giving cooldown opportunities to just one language.
export function sequence(slot) {
  snapshot(slot);
  const window = Math.floor(slot / 2);
  const ids = window >= 2 ? panel.toReversed() : panel;
  return ids.map((_, i) => ids[window === 1 || window === 2 ? i ^ 1 : i]);
}

export function checkStart(previous, slot, now) {
  checkSpacing(previous, slot, now);
  if (slot && slot % 2 === 0)
    assert(now - Date.parse(previous[slot - 2].startedAt) >= 4 * 3600000, "Four hours between windows");
}

export function checkSpacing(previous, slot, now) {
  assert.equal(previous.length, slot);
  for (const [index, p] of previous.entries()) assert.equal(p.slot, index);
  if (slot) assert(now - Date.parse(previous.at(-1).finishedAt) >= 120000, "Two minutes between sessions");
}

export function allowance(used) {
  assert(Number.isInteger(used) && used >= 0 && used <= perProcess);
  return Math.min(6, perProcess - used);
}

const hit = (r) => r.count > 0;
const strict = (r) => hit(r) && r.ms < 5000;
const executed = (a, provider) => a.provider === provider && a.status !== "backoff" && !a.cachedEmpty && !a.resumed;
const bing = (r) => r.attempts.some((a) => executed(a, "bing"));

const only = (data, keys) => {
  for (const key of Object.keys(data)) assert(keys.includes(key), `Unexpected field: ${key}`);
};
const timingKeys = [
  "transportAttempts",
  "emptyRetries",
  "validationTimeouts",
  "validationReuseHits",
  "extendedValidationReuseHits",
  "fallbackDnsStarts",
  "fallbackDnsUses",
  "ddgDnsDeferrals",
  "recoveryTripsAvoided",
  "urlValidationMs",
  "dns4Ms",
  "dns6Ms",
  "socketLookupMs",
  "connectAndHeadersMs",
  "bodyMs",
  "parseMs",
  "waitMs",
];

export function inspect(report) {
  const { rows, startedAt, finishedAt, ...meta } = report;
  assert.deepEqual(meta, snapshot(report.slot));
  return inspectRows(report, sequence(report.slot), report.arm === "after");
}

export function inspectRows(report, queries, supportsTrials, isPacedTrial = () => false) {
  const { rows, startedAt, finishedAt } = report;
  assert.equal(rows.length, queries.length);
  let used = 0;
  let next = Date.parse(startedAt);
  for (const [i, r] of rows.entries()) {
    only(r, [
      "id",
      "startedAt",
      "ms",
      "cache",
      "count",
      "source",
      "error",
      "trial",
      "challenge",
      "network",
      "attempts",
    ]);
    only(r.network, ["requests", "rejected", "failures", "peakConcurrency"]);
    assert.equal(r.id, queries[i].id);
    // Allow for wall-clock rounding and native timer precision across the two clocks.
    assert(Date.parse(r.startedAt) >= next - 20, "Insufficient gap");
    assert(Number.isFinite(r.ms) && r.ms >= 0);
    next = Date.parse(r.startedAt) + r.ms + delayMs;
    assert(Number.isInteger(r.count) && r.count >= 0 && r.count <= 5);
    assert(["hit", "miss", null].includes(r.cache));
    if (hit(r)) assert.equal(r.error, undefined);
    else assert.equal(r.error, allowance(used) ? "tool" : "budget");
    assert.equal(typeof r.challenge, "boolean");
    if (r.challenge) assert(r.attempts.some((a) => a.provider === "duckduckgo" && a.status === "error"));
    assert(["bing", "marginalia", "duckduckgo", null].includes(r.source));
    assert.equal(r.source !== null, hit(r));
    assert.equal(typeof r.trial, "boolean");
    const { requests, rejected, failures, peakConcurrency } = r.network;
    for (const n of [requests, rejected, failures]) assert(Number.isInteger(n) && n >= 0);
    assert(requests <= allowance(used) && failures <= requests);
    assert.equal(peakConcurrency, requests ? 1 : 0);
    used += requests;
    let attempts = 0;
    for (const a of r.attempts) {
      only(a, [
        "provider",
        "status",
        "durationMs",
        "resultCount",
        "cachedEmpty",
        "requestedWaitMs",
        "resumed",
        "phaseTimings",
      ]);
      only(a.phaseTimings ?? {}, timingKeys);
      if (a.cachedEmpty !== undefined) assert.equal(a.cachedEmpty, true);
      if (a.resumed !== undefined) assert.equal(a.resumed, true);
      if (a.requestedWaitMs !== undefined) assert(Number.isFinite(a.requestedWaitMs) && a.requestedWaitMs >= 0);
      assert(["duckduckgo", "bing", "marginalia"].includes(a.provider));
      assert(["ok", "empty", "error", "backoff", "deferred"].includes(a.status));
      assert(Number.isInteger(a.durationMs) && a.durationMs >= 0);
      assert(Number.isInteger(a.resultCount) && a.resultCount >= 0);
      assert.equal(a.status === "ok", a.resultCount > 0);
      for (const value of Object.values(a.phaseTimings ?? {})) assert(Number.isSafeInteger(value) && value >= 0);
      attempts += a.phaseTimings?.transportAttempts ?? 0;
    }
    // Dispatch is counted only after the transport budget admits the hop.
    assert.equal(attempts, requests);
    if (r.error === "budget") assert.equal(r.attempts.length, 0);
    if (hit(r) && r.cache !== "hit") {
      const winner = r.attempts.at(-1);
      assert.equal(winner.status, "ok");
      assert.equal(winner.provider, r.source);
      assert(winner.resultCount >= r.count);
    }
    if (r.trial) {
      assert(supportsTrials);
      // A pending DDG probe is ordered last. Older trials always start with DDG in backoff.
      const paced = isPacedTrial(i);
      if (!paced) {
        assert.equal(r.attempts[0]?.status, "backoff");
        assert.equal(r.attempts[0]?.provider, "duckduckgo");
      }
      assert(executed(r.attempts[paced ? 0 : 1], "marginalia"));
    }
  }
  assert(Date.parse(finishedAt) >= next - delayMs - 20);
  return rows.map((r) => ({
    ...r,
    window: 1 + Math.floor(report.slot / 2),
    locale: panel.find((q) => q.id === r.id).locale,
  }));
}

export function metrics(rows) {
  const times = rows.map((r) => r.ms).sort((a, b) => a - b);
  const rank = (p) => times[Math.ceil(p * times.length) - 1] ?? null;
  const count = (fn) => rows.filter(fn).length;
  const attempts = rows.flatMap((r) => r.attempts);
  const items = (rs) => rs.reduce((n, r) => n + r.count, 0);
  const total = (key) => rows.reduce((n, r) => n + r.network[key], 0);
  const hops = (name) =>
    attempts.filter((a) => a.provider === name).reduce((n, a) => n + (a.phaseTimings?.transportAttempts ?? 0), 0);
  const backoff = (name) => count((r) => r.attempts.some((a) => a.provider === name && a.status === "backoff"));
  const trialOutcomes = {};
  for (const row of rows) {
    if (!row.trial) continue;
    // A resumed page is part of the original trial. Count its initial disposition once.
    const { status } = row.attempts.find((a) => executed(a, "marginalia"));
    trialOutcomes[status] = (trialOutcomes[status] ?? 0) + 1;
  }
  return {
    n: rows.length,
    hits: count(hit),
    strict: count(strict),
    p50: rank(0.5),
    p95: rank(0.95),
    max: rank(1),
    bingCalls: count(bing),
    bingWins: count((r) => r.source === "bing"),
    bingItems: items(rows.filter((r) => r.source === "bing")),
    items: items(rows),
    bingHops: hops("bing"),
    retries: attempts.reduce((n, a) => n + (a.phaseTimings?.emptyRetries ?? 0), 0),
    marginaliaCalls: count((r) => r.attempts.some((a) => executed(a, "marginalia"))),
    marginaliaWins: count((r) => r.source === "marginalia"),
    marginaliaHops: hops("marginalia"),
    marginaliaBackoff: backoff("marginalia"),
    trials: count((r) => r.trial),
    trialOutcomes,
    avoided: count((r) => r.trial && !bing(r) && r.source === "marginalia"),
    recoveredByBing: count((r) => r.trial && r.source === "bing"),
    deferred: count((r) => r.attempts.some((a) => a.status === "deferred")),
    resumed: count((r) => r.attempts.some((a) => a.resumed)),
    ddgChallenge: count((r) => r.challenge),
    ddgBackoff: backoff("duckduckgo"),
    exhausted: count((r) => r.error === "budget"),
    cacheHits: count((r) => r.cache === "hit"),
    admissions: total("requests"),
    rejected: total("rejected"),
    failures: total("failures"),
  };
}

export function compare(before, after) {
  const key = (r) => `${r.window}/${r.id}`;
  const paired = new Map(after.map((r) => [key(r), r]));
  assert.equal(paired.size, after.length);
  assert.equal(before.length, after.length);
  const pairs = before.map((a) => {
    const b = paired.get(key(a));
    assert(b, "Missing or duplicate pair");
    paired.delete(key(a));
    return [a, b];
  });
  const changes = (fn, was) => pairs.filter(([a, b]) => fn(a) === was && fn(b) !== was).length;
  return {
    gained: changes(hit, false),
    lost: changes(hit, true),
    strictGained: changes(strict, false),
    strictLost: changes(strict, true),
    bingAvoided: changes(bing, true),
    bingAdded: changes(bing, false),
    faster: pairs.filter(([a, b]) => b.ms < a.ms).length,
    slower: pairs.filter(([a, b]) => b.ms > a.ms).length,
    slowerTrials: pairs.filter(([a, b]) => b.trial && b.ms > a.ms).length,
    bingToMarginalia: pairs.filter(([a, b]) => a.source === "bing" && b.source === "marginalia").length,
    marginaliaToBing: pairs.filter(([a, b]) => a.source === "marginalia" && b.source === "bing").length,
  };
}

export function read(slot) {
  return readReceipt(receipt(slot));
}

export function readReceipt(file) {
  const [meta, ...lines] = readLines(file);
  const footer = lines.pop();
  return { ...meta, rows: lines, ...footer };
}

export function verify(reports) {
  const arms = { before: [], after: [] };
  for (const [slot, r] of reports.entries()) {
    assert.equal(r.slot, slot);
    checkStart(reports.slice(0, slot), slot, Date.parse(r.startedAt));
    arms[r.arm].push(...inspect(r));
  }
  return arms;
}

function sessionTiming({ slot, arm, startedAt, rows }) {
  const first = rows[0];
  const span = Date.parse(rows.at(-1).startedAt) - Date.parse(first.startedAt);
  const callsBeforeLast = rows.slice(0, -1).reduce((n, r) => n + r.ms, 0);
  return {
    slot,
    arm,
    startedAt,
    setupMs: Date.parse(first.startedAt) - Date.parse(startedAt),
    firstId: first.id,
    firstCallMs: first.ms,
    // Includes pauses and client-side bookkeeping between timed calls.
    betweenCallsMs: Math.round(span - callsBeforeLast),
  };
}

if (import.meta.main) {
  const reports = order.map((_, i) => read(i));
  const { before, after } = verify(reports);
  const summarize = (a, b) => ({ before: metrics(a), after: metrics(b), paired: compare(a, b) });
  console.log(
    JSON.stringify(
      {
        overall: summarize(before, after),
        sessions: reports.map(sessionTiming),
        windows: [1, 2, 3, 4].map((w) =>
          summarize(
            before.filter((r) => r.window === w),
            after.filter((r) => r.window === w),
          ),
        ),
        languages: ["en", "tr"].map((lang) =>
          summarize(
            before.filter((r) => r.locale === lang),
            after.filter((r) => r.locale === lang),
          ),
        ),
        misses: [...before, ...after].filter((r) => !strict(r)),
      },
      null,
      2,
    ),
  );
}
