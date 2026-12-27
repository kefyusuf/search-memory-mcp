#!/usr/bin/env node
// Transparent observer for explicit real-application qualification runs only.
import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { StringDecoder } from "node:string_decoder";
import { createRpcTimingObserver } from "./client-rpc-timing.mjs";

const trace = process.env.QUALIFICATION_TRACE;
if (!trace) throw new Error("Explicit QUALIFICATION_TRACE is required");
const child = spawn(
  process.execPath,
  [
    "--import",
    new URL("./qualification-cache.mjs", import.meta.url).href,
    fileURLToPath(
      new URL(
        process.env.QUALIFICATION_LIVE_PROVIDER_BUDGET ? "./qualification-live-server.mjs" : "../build/cli.js",
        import.meta.url,
      ),
    ),
  ],
  { stdio: ["pipe", "pipe", "pipe"], env: process.env },
);
const requests = new Map();
const timing = createRpcTimingObserver();
const decoder = { client: new StringDecoder("utf8"), server: new StringDecoder("utf8") };
const buffers = { client: "", server: "" };
record({ event: "start", pid: process.pid, serverPid: child.pid });
process.stdin.on("data", (chunk) => {
  observe("client", chunk);
  child.stdin.write(chunk);
});
process.stdin.on("end", () => {
  record({ event: "client-eof" });
  child.stdin.end();
  setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) {
      record({ event: "proxy-shutdown-escalation", signal: "SIGTERM" });
      child.kill("SIGTERM");
    }
  }, 5000).unref();
  setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) {
      record({ event: "proxy-shutdown-escalation", signal: "SIGKILL" });
      child.kill("SIGKILL");
    }
  }, 10000).unref();
});
child.stdout.on("data", (chunk) => {
  observe("server", chunk);
  process.stdout.write(chunk);
});
child.stderr.pipe(process.stderr);
child.on("error", () => {
  record({ event: "server-start-error" });
  process.exitCode = 1;
});
child.on("close", (code, signal) => {
  record({ event: "server-exit", code, signal });
  process.exit(code ?? 1);
});
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () => {
    record({ event: "proxy-signal", signal });
    child.kill(signal);
  });
process.stdout.on("error", () => child.kill("SIGTERM"));
child.stdin.on("error", () => record({ event: "server-stdin-closed" }));

function observe(direction, chunk) {
  buffers[direction] += decoder[direction].write(chunk);
  let newline;
  while ((newline = buffers[direction].indexOf("\n")) >= 0) {
    const line = buffers[direction].slice(0, newline);
    buffers[direction] = buffers[direction].slice(newline + 1);
    try {
      const message = JSON.parse(line);
      const info = { direction, id: message.id, method: message.method, ...timing(direction, message) };
      if (direction === "client" && message.id !== undefined)
        requests.set(message.id, { method: message.method, name: message.params?.name });
      if (message.method === "initialize")
        Object.assign(info, {
          protocolVersion: message.params?.protocolVersion,
          clientInfo: message.params?.clientInfo,
        });
      if (message.method === "tools/call") info.tool = message.params?.name;
      if (message.method === "notifications/cancelled") info.requestId = message.params?.requestId;
      if (direction === "server" && message.id !== undefined) {
        Object.assign(info, requests.get(message.id), {
          errorCode: message.error?.code,
          isError: message.result?.isError,
        });
        if (message.result?.protocolVersion) info.protocolVersion = message.result.protocolVersion;
        if (message.result?.tools)
          info.tools = message.result.tools.map((tool) => ({
            name: tool.name,
            inputSchemaType: tool.inputSchema?.type,
          }));
        requests.delete(message.id);
      }
      record(info);
    } catch {
      record({ direction, event: "invalid-json-rpc-line" });
    }
  }
}
function record(value) {
  appendFileSync(trace, `${JSON.stringify({ at: new Date().toISOString(), ...value })}\n`);
}
