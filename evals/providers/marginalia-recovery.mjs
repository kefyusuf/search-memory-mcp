// Paired short sessions. Both builds already support priority during DDG cooldown.
import assert from "node:assert/strict";
import {
  checkSpacing,
  compare,
  corpus,
  delayMs,
  inspectRows,
  metrics,
  panel,
  perProcess,
  readReceipt,
} from "./mcp-window.mjs";

const builds = {
  before: {
    commit: "d419376d5f51964eb387c17eb42c0228f273c953",
    build: "e9e28a8fec55fd98106c8bec2dd824ca7f081ab51a7b04b2c78f109667b6e48c",
  },
  after: {
    commit: "8d907c6ed8e6d5a74b12ddf5cc7768c3c0ceb086",
    build: "d61c7edbe32ceeceb72f3140aead6a399d368ace05a30ceef0b9347e5357ede3",
  },
};
export const order = ["before", "after", "after", "before"];
export const checkStart = checkSpacing;
export const receipt = (slot) => new URL(`./marginalia-recovery-${slot}.jsonl`, import.meta.url);
export const read = (slot) => readReceipt(receipt(slot));

// Observe the original predicate calls. A low-yield signal alone cannot prove a
// trial would have won its lease. Count recovery only for a live foreground attempt.
export function observe(app, arm) {
  let lowYield = false,
    due = false;
  if (arm === "after") {
    const peer = app.providers.find((p) => p.name === "marginalia");
    const tracker = app.healthTracker;
    const yields = peer.shouldYieldTrial.bind(peer);
    const eligible = tracker.isTrialRecoveryDue.bind(tracker);
    peer.shouldYieldTrial = (locale) => {
      const answer = yields(locale);
      lowYield ||= answer;
      return answer;
    };
    tracker.isTrialRecoveryDue = (name) => {
      const answer = eligible(name);
      due ||= answer;
      return answer;
    };
  }
  return (attempts) => {
    const first = attempts.find((a) => a.status !== "backoff" && !a.cachedEmpty);
    const decision = { lowYield, recovery: due && first?.provider === "marginalia" };
    lowYield = due = false;
    return decision;
  };
}

export function snapshot(slot) {
  const arm = order[slot];
  assert(arm && Number.isInteger(slot), "Recovery study expects slot 0..3");
  return { slot, arm, ...builds[arm], corpus, node: "v24.22.0", delayMs, perProcess };
}

export function sequence(slot) {
  snapshot(slot);
  // Put historical clean misses close together, then repeat the original forward order.
  return slot < 2 ? [1, 2, 3, 6, 5, 8, 7, 12, 9, 14, 11, 4, 13, 10, 15, 16].map((i) => panel[i - 1]) : panel;
}

export function inspect(report) {
  const { rows, startedAt, finishedAt, ...meta } = report;
  assert.deepEqual(meta, snapshot(meta.slot));
  const clean = rows.map(({ decision, ...row }) => {
    const { lowYield, recovery } = decision;
    assert.deepEqual(decision, { lowYield, recovery });
    assert.equal(typeof lowYield, "boolean");
    assert.equal(typeof recovery, "boolean");
    if (lowYield || recovery) assert.equal(meta.arm, "after");
    if (lowYield) assert(!row.trial && !recovery);
    if (recovery) assert.equal(row.attempts.find((a) => a.status !== "backoff")?.provider, "marginalia");
    return row;
  });
  return inspectRows({ ...report, rows: clean }, sequence(meta.slot), true).map((row, i) => ({
    ...row,
    decision: rows[i].decision,
  }));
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

if (import.meta.main) {
  const sessions = order.map((_, i) => read(i));
  const { before, after } = verify(sessions);
  const describe = (rows) => ({
    ...metrics(rows),
    lowYield: rows.filter((r) => r.decision.lowYield).length,
    recovery: rows.filter((r) => r.decision.recovery).length,
  });
  console.log(
    JSON.stringify(
      {
        before: describe(before),
        after: describe(after),
        paired: compare(before, after),
        sessions: sessions.map((r) => ({
          slot: r.slot,
          arm: r.arm,
          startedAt: r.startedAt,
          setupMs: Date.parse(r.rows[0].startedAt) - Date.parse(r.startedAt),
          ...describe(r.rows),
        })),
        exceptions: [...before, ...after].filter((r) => !r.count || r.ms >= 5000),
      },
      null,
      2,
    ),
  );
}
