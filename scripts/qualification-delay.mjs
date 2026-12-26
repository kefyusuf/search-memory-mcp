#!/usr/bin/env node
// Explicit response-latency fixture, never a production entrypoint.
import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { StringDecoder } from "node:string_decoder";
import { fileURLToPath } from "node:url";
import { ResponseGate } from "./client-response-gate.mjs";

const trace = process.env.QUALIFICATION_TRACE;
if (!trace) throw new Error("Explicit QUALIFICATION_TRACE is required");
const delayMs = Number(process.env.QUALIFICATION_RESPONSE_DELAY_MS ?? "30000");
const child = spawn(process.execPath, [fileURLToPath(new URL("./trace-stdio.mjs", import.meta.url))], {
  env: process.env,
  stdio: ["pipe", "pipe", "pipe"],
});
const gate = new ResponseGate({
  delayMs,
  emit: (line) => process.stdout.write(`${line}\n`),
  onHold: (id) => record({ event: "fixture-response-held", requestId: id, delayMs }),
});
const decoder = new StringDecoder("utf8");
let buffer = "";
record({ event: "fixture-start", pid: process.pid, observerPid: child.pid });
process.stdin.on("data", (chunk) => {
  buffer += decoder.write(chunk);
  let newline;
  while ((newline = buffer.indexOf("\n")) >= 0) {
    gate.client(JSON.parse(buffer.slice(0, newline)));
    buffer = buffer.slice(newline + 1);
  }
  child.stdin.write(chunk);
});
process.stdin.on("end", () => {
  record({ event: "fixture-client-eof", discardedResponses: gate.close() });
  child.stdin.end();
});
createInterface({ input: child.stdout }).on("line", (line) => gate.server(line));
child.stderr.pipe(process.stderr);
child.on("close", (code, signal) => {
  gate.close();
  record({ event: "fixture-exit", code, signal });
  process.exit(code ?? 1);
});
child.on("error", () => {
  gate.close();
  process.exitCode = 1;
});
child.stdin.on("error", () => {});
process.stdout.on("error", () => {
  gate.close();
  child.kill("SIGTERM");
});
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () => {
    record({ event: "fixture-signal", signal, discardedResponses: gate.close() });
    child.kill(signal);
  });
function record(value) {
  appendFileSync(trace, `${JSON.stringify({ at: new Date().toISOString(), ...value })}\n`);
}
