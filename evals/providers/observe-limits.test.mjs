import assert from "node:assert/strict";
import test from "node:test";
import { observeLimits } from "./observe-limits.mjs";

test("records only eligibility and native timeout, preserving arguments and errors", async () => {
  const observations = [];
  const failure = new DOMException("timeout", "TimeoutError");
  const provider = {
    name: "bing",
    async execute(...args) {
      assert.equal(this, provider);
      assert.equal(args[3], true);
      throw failure;
    },
  };
  const watched = observeLimits(provider, observations);
  await assert.rejects(watched.execute("secret", {}, undefined, true), (e) => e === failure);
  assert.deepEqual(observations, [{ provider: "bing", ready: true, timeout: true }]);
});
test("ordinary completion is not a timeout", async () => {
  const observations = [];
  const value = [];
  const provider = {
    name: "duckduckgo",
    async execute() {
      return value;
    },
  };
  assert.equal(await observeLimits(provider, observations).execute("secret", {}), value);
  assert.deepEqual(observations, [{ provider: "duckduckgo", ready: false, timeout: false }]);
});
