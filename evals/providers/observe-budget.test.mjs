import assert from "node:assert/strict";
import test from "node:test";
import { observeBudget } from "./observe-budget.mjs";
test("captures actual timers and restores the native timer even after failure", async () => {
  const original = AbortSignal.timeout,
    rows = [];
  const err = new DOMException("timeout", "TimeoutError");
  const watched = observeBudget(
    {
      name: "bing",
      async execute() {
        assert.ok(AbortSignal.timeout(15000) instanceof AbortSignal);
        AbortSignal.timeout(15000);
        AbortSignal.timeout(813);
        throw err;
      },
    },
    rows,
  );
  await assert.rejects(watched.execute("private", {}, undefined, true, performance.now() + 3000), (e) => e === err);
  assert.equal(AbortSignal.timeout, original);
  assert.deepEqual(rows, [{ provider: "bing", ready: true, timeout: true, timers: [15000, 15000, 813] }]);
});
