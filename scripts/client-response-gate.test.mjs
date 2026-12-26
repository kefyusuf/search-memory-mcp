import assert from "node:assert/strict";
import test from "node:test";
import { ResponseGate } from "./client-response-gate.mjs";

function setup() {
  const output = [];
  let release;
  const gate = new ResponseGate({
    emit: (line) => output.push(JSON.parse(line)),
    onHold: () => {},
    delayMs: 1000,
    schedule: (fn) => {
      release = fn;
      return 1;
    },
    cancelSchedule: () => {},
  });
  return { gate, output, release: () => release() };
}
test("latency fixture preserves response/notification order and only delays status", () => {
  const { gate, output, release } = setup();
  gate.client({ id: 1, method: "tools/list" });
  gate.server(JSON.stringify({ id: 1, result: { tools: [] } }));
  assert.equal(output.length, 1);
  gate.client({ id: 2, method: "tools/call", params: { name: "server_status" } });
  gate.server(JSON.stringify({ id: 2, result: {} }));
  gate.server(JSON.stringify({ method: "notification" }));
  assert.equal(output.length, 1);
  release();
  assert.deepEqual(
    output.map((x) => x.id ?? x.method),
    [1, 2, "notification"],
  );
});
test("client cancellation discards only the held response, preserving unrelated traffic", () => {
  const { gate, output } = setup();
  gate.client({ id: 2, method: "tools/call", params: { name: "server_status" } });
  gate.server(JSON.stringify({ id: 2, result: {} }));
  gate.server(JSON.stringify({ id: 3, result: {} }));
  gate.client({ method: "notifications/cancelled", params: { requestId: 2 } });
  assert.deepEqual(
    output.map((x) => x.id),
    [3],
  );
});
test("closed client transport never receives a delayed result", () => {
  const { gate, output, release } = setup();
  gate.client({ id: 2, method: "tools/call", params: { name: "server_status" } });
  gate.server(JSON.stringify({ id: 2, result: {} }));
  assert.equal(gate.close(), 1);
  release();
  assert.deepEqual(output, []);
});
