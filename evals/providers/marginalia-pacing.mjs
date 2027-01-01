import assert from "node:assert/strict";
import {
  checkStart,
  compare,
  corpus,
  delayMs,
  inspectRows,
  metrics,
  order,
  panel,
  perProcess,
  readReceipt,
} from "./mcp-window.mjs";
import { observe as observeRecovery } from "./marginalia-recovery.mjs";

export { checkStart, order };
const builds = {
  before: {
    commit: "83f33148194a18da8852921435ad3ae182b6ea92",
    build: "e726bfaf30510453ed7c833850b1b5cc46db5e73cabe268f0361c2a489525ce5",
  },
  after: {
    commit: "7d9aea2dc6f8e4c7af4d1e8a07d96db5429fd940",
    build: "c55d489bae97cac60f6abbafd78e43fdf2e7eaa4b47e119840974c72c2b47022",
  },
};
export const receipt = (slot) => new URL(`./marginalia-pacing-${slot}.jsonl`, import.meta.url);
export const read = (slot) => readReceipt(receipt(slot));

export function snapshot(slot) {
  const arm = order[slot];
  assert(arm && Number.isInteger(slot));
  return { slot, arm, ...builds[arm], corpus, node: "v24.22.0", delayMs, perProcess, pauseMs: 125000 };
}

export function sequence(slot) {
  snapshot(slot);
  return panel;
}

// A one-second wait was handed to Bing while DDG was behind the healthy peers.
function handoff(attempts) {
  const [first, second] = attempts;
  return (
    attempts.length === 2 &&
    first.provider === "marginalia" &&
    first.status === "deferred" &&
    first.requestedWaitMs === 1000 &&
    second.provider === "bing" &&
    second.status === "ok"
  );
}

export function observe(app, arm) {
  // Both snapshots include the earlier low-yield and recovery logic.
  const recovery = observeRecovery(app, "after", true);
  const tracker = app.healthTracker;
  const active = arm === "after" ? tracker.isPacingWaits.bind(tracker) : undefined;
  let paced = false;
  if (active) {
    tracker.isPacingWaits = (name) => {
      const answer = active(name);
      if (name === "duckduckgo" && answer) paced = true;
      return answer;
    };
  }
  return (attempts) => {
    // Only the pure clock predicate is read after a handoff. Never take a trial or a probe.
    const armed = !!active && !paced && handoff(attempts) && active("duckduckgo");
    const result = { ...recovery(attempts), armed, paced };
    paced = false;
    return result;
  };
}

export function inspect(report) {
  const { rows, startedAt, finishedAt, ...meta } = report;
  assert.deepEqual(meta, snapshot(meta.slot));
  assert.equal(rows.length, panel.length);
  assert(
    Date.parse(rows[8].startedAt) - Date.parse(rows[7].startedAt) - rows[7].ms >= meta.pauseMs - 20,
    "Missing pause after q008",
  );
  let previousWait = -Infinity,
    lastActivation = -Infinity;
  const clean = rows.map(({ decision, ...row }) => {
    const { lowYield, recovery, cooldown, armed, paced } = decision;
    assert.deepEqual(decision, { lowYield, recovery, cooldown, armed, paced });
    for (const bit of [lowYield, recovery, armed, paced]) assert.equal(typeof bit, "boolean");
    assert([null, "challenge", "retry-after"].includes(cooldown));
    if (cooldown) assert(row.attempts.some((a) => a.provider === "marginalia" && a.status === "error"));
    if (lowYield) assert(!row.trial && !recovery);
    if (recovery)
      assert.equal(row.attempts.find((a) => a.status !== "backoff" && !a.cachedEmpty)?.provider, "marginalia");
    if (armed || paced) assert.equal(meta.arm, "after");
    // The transition happens inside a call. Use its end as a conservative upper bound.
    const start = Date.parse(row.startedAt);
    if (armed) {
      assert(!paced && !row.trial && handoff(row.attempts) && start - previousWait < 30020, "Missing second handoff");
      lastActivation = start + row.ms;
    }
    if (paced) assert(start - lastActivation < 30020, "Pacing without a recent activation");
    if (handoff(row.attempts) && !row.trial && !paced) previousWait = start + row.ms;
    if (row.source === "marginalia" || row.challenge || row.source === "duckduckgo") previousWait = -Infinity;
    return row;
  });
  return inspectRows({ ...report, rows: clean }, panel, true, (i) => rows[i].decision.paced).map((r, i) => ({
    ...r,
    slot: meta.slot,
    decision: rows[i].decision,
  }));
}

export function verify(reports) {
  const arms = { before: [], after: [] };
  for (const [slot, report] of reports.entries()) {
    assert.equal(report.slot, slot);
    checkStart(reports.slice(0, slot), slot, Date.parse(report.startedAt));
    const rows = inspect(report);
    arms[report.arm].push(...rows);
  }
  return arms;
}

const pacedTrial = (r) => r.decision.paced && r.trial;
function stats(rows) {
  const m = metrics(rows);
  return {
    ...m,
    ddgHops: m.admissions - m.marginaliaHops - m.bingHops,
    ddgWins: rows.filter((r) => r.source === "duckduckgo").length,
    handoffs: rows.filter((r) => handoff(r.attempts)).length,
    armed: rows.filter((r) => r.decision.armed).length,
    paced: rows.filter((r) => r.decision.paced).length,
    pacedTrials: rows.filter(pacedTrial).length,
    lowYield: rows.filter((r) => r.decision.lowYield).length,
    recovery: rows.filter((r) => r.decision.recovery).length,
  };
}

export function summarize(reports) {
  assert.equal(reports.length, order.length);
  const { before, after } = verify(reports);
  const paired = (include) => {
    const a = before.filter(include),
      b = after.filter(include);
    return { before: stats(a), after: stats(b), paired: compare(a, b) };
  };
  const pre = new Set(panel.slice(0, 8).map((q) => q.id));
  // Select by the actual routing decision, then match the same query in the same control window.
  const key = (r) => `${r.window}/${r.id}`;
  const exposed = (include) => {
    const keys = new Set(after.filter((r) => r.decision.paced && include(r)).map(key));
    return paired((r) => keys.has(key(r)));
  };
  return {
    overall: paired(() => true),
    pre: paired((r) => pre.has(r.id)),
    post: paired((r) => !pre.has(r.id)),
    exposed: exposed(() => true),
    // An active timer alone does not mean Marginalia could have run.
    pacedRoutes: {
      trial: exposed((r) => r.trial),
      bingFirst: exposed((r) => r.attempts[0]?.provider === "bing"),
      backoff: exposed((r) => r.attempts[0]?.provider === "marginalia" && r.attempts[0].status === "backoff"),
    },
    windows: [1, 2, 3, 4].map((w) => paired((r) => r.window === w)),
    sessions: reports.map(({ slot, arm, startedAt, rows }) => {
      const setupMs = Date.parse(rows[0].startedAt) - Date.parse(startedAt);
      const ids = (fn) => rows.filter(fn).map((r) => r.id);
      return {
        slot,
        arm,
        startedAt,
        setupMs,
        firstWithSetupMs: setupMs + rows[0].ms,
        ...stats(rows),
        armedIds: ids((r) => r.decision.armed),
        pacedIds: ids((r) => r.decision.paced),
        pacedTrialIds: ids(pacedTrial),
      };
    }),
    exceptions: [...before, ...after].filter((r) => !r.count || r.ms >= 5000),
  };
}

if (import.meta.main) console.log(JSON.stringify(summarize(order.map((_, i) => read(i))), null, 2));
