// Matched sessions. Both builds already support priority during DDG cooldown.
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
  target: {
    commit: "e4ec5ff964c43114766d1a594f03a7b8da564418",
    build: "e726bfaf30510453ed7c833850b1b5cc46db5e73cabe268f0361c2a489525ce5",
  },
};
export const order = ["before", "after", "after", "before"];
// Preserve the first pair on its measured commit. Slot 2 includes the late-error guard.
export const buildDirectory = (slot) => (slot === 2 ? "target" : order[slot]);
export const checkStart = checkSpacing;
export const receipt = (slot) => new URL(`./marginalia-recovery-${slot}.jsonl`, import.meta.url);
export const read = (slot) => readReceipt(receipt(slot));

// Observe the original predicate calls. A low-yield signal alone cannot prove a
// trial would have won its lease. Count recovery only for a live foreground attempt.
export function observe(app, arm, classify = false) {
  let lowYield = false,
    due = false,
    cooldown = null;
  const tracker = app.healthTracker;
  if (classify) {
    for (const [method, kind] of [
      ["recordChallenge", "challenge"],
      ["recordRateLimit", "retry-after"],
    ]) {
      const original = tracker[method].bind(tracker);
      tracker[method] = (name, ...args) => {
        if (name === "marginalia") cooldown = kind;
        return original(name, ...args);
      };
    }
  }
  if (arm === "after") {
    const peer = app.providers.find((p) => p.name === "marginalia");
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
    const decision = { lowYield, recovery: due && first?.provider === "marginalia", ...(classify ? { cooldown } : {}) };
    lowYield = due = false;
    cooldown = null;
    return decision;
  };
}

export function snapshot(slot) {
  const arm = order[slot];
  assert(arm && Number.isInteger(slot), "Recovery study expects slot 0..3");
  return {
    slot,
    arm,
    ...builds[buildDirectory(slot)],
    corpus,
    node: "v24.22.0",
    delayMs,
    perProcess,
    ...(slot >= 2 ? { pauseMs: 125000 } : {}),
  };
}

export function sequence(slot) {
  snapshot(slot);
  // Put historical clean misses close together, then repeat the original forward order.
  return slot < 2 ? [1, 2, 3, 6, 5, 8, 7, 12, 9, 14, 11, 4, 13, 10, 15, 16].map((i) => panel[i - 1]) : panel;
}

export function inspect(report) {
  const { rows, startedAt, finishedAt, ...meta } = report;
  assert.deepEqual(meta, snapshot(meta.slot));
  if (meta.pauseMs)
    assert(
      Date.parse(rows[8].startedAt) - Date.parse(rows[7].startedAt) - rows[7].ms >= meta.pauseMs - 20,
      "Missing recovery pause",
    );
  const clean = rows.map(({ decision, ...row }) => {
    const { lowYield, recovery, cooldown } = decision;
    assert.deepEqual(decision, { lowYield, recovery, ...(meta.pauseMs ? { cooldown } : {}) });
    if (meta.pauseMs) {
      assert([null, "challenge", "retry-after"].includes(cooldown));
      if (cooldown) assert(row.attempts.some((a) => a.provider === "marginalia" && a.status === "error"));
    }
    assert.equal(typeof lowYield, "boolean");
    assert.equal(typeof recovery, "boolean");
    if (lowYield || recovery) assert.equal(meta.arm, "after");
    if (lowYield) assert(!row.trial && !recovery);
    if (recovery)
      assert.equal(row.attempts.find((a) => a.status !== "backoff" && !a.cachedEmpty)?.provider, "marginalia");
    return row;
  });
  return inspectRows({ ...report, rows: clean }, sequence(meta.slot), true).map((row, i) => ({
    ...row,
    slot: meta.slot,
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

export function summarize(sessions) {
  assert.equal(sessions.length, order.length);
  const { before, after } = verify(sessions);
  return {
    pairs: [1, 2].map((w) =>
      compare(
        before.filter((r) => r.window === w),
        after.filter((r) => r.window === w),
      ),
    ),
    sessions: sessions.map((r) => ({
      slot: r.slot,
      arm: r.arm,
      commit: r.commit,
      startedAt: r.startedAt,
      setupMs: Date.parse(r.rows[0].startedAt) - Date.parse(r.startedAt),
      ...metrics(r.rows),
      lowYield: r.rows.filter((row) => row.decision.lowYield).length,
      recovery: r.rows.filter((row) => row.decision.recovery).length,
      cooldowns: r.pauseMs
        ? r.rows.flatMap((row) => (row.decision.cooldown ? [[row.id, row.decision.cooldown]] : []))
        : null,
    })),
    exceptions: [...before, ...after].filter((r) => !r.count || r.ms >= 5000),
  };
}

if (import.meta.main) {
  console.log(JSON.stringify(summarize(order.map((_, i) => read(i))), null, 2));
}
