import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { promises as dns } from "node:dns";
import { createServer, type Server } from "node:http";
import { connect, type AddressInfo } from "node:net";
import type { Agent, buildConnector } from "undici";
import { closeGuardedHttpAgents, createGuardedHttpFetcher, BlockedFetchUrlError } from "../security/guarded-fetch.js";

const transport = vi.hoisted(() => ({
  connector: undefined as buildConnector.connector | undefined,
  oldDefault: false,
}));

// Only this test connector maps a public fixture URL to our owned loopback server.
// Production guard checks are unchanged; guarded-fetch.test.ts covers real socket denial.
vi.mock("undici", async (importOriginal) => {
  const actual = await importOriginal<typeof import("undici")>();
  class FixtureAgent extends actual.Agent {
    constructor(options: Agent.Options = {}) {
      const configured = { ...options, ...(transport.connector ? { connect: transport.connector } : {}) };
      // Paired control strips only our idle policy, retaining installed Undici defaults.
      if (transport.oldDefault) delete configured.keepAliveTimeout;
      super(configured);
    }
  }
  return { ...actual, Agent: FixtureAgent };
});

let server: Server;
let connections: number;
let requests: number;
let hint: string;
let url: string;
let onStall: (() => void) | undefined;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

beforeEach(async () => {
  connections = 0;
  requests = 0;
  hint = "max=1000"; // No server idle-timeout hint: isolate the client's default.
  onStall = undefined;
  transport.oldDefault = false;
  vi.spyOn(dns, "resolve4").mockResolvedValue(["93.184.216.34"] as never);
  vi.spyOn(dns, "resolve6").mockResolvedValue([] as never);
  server = createServer((request, response) => {
    requests++;
    if (request.url === "/stall") {
      onStall?.();
      return;
    }
    response.setHeader("Connection", "keep-alive");
    response.setHeader("Keep-Alive", hint);
    response.end("fixture");
  });
  server.keepAliveTimeout = 20_000;
  server.on("connection", () => connections++);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  url = `http://public.example:${port}`;
  transport.connector = (_options, callback) => {
    const socket = connect({ host: "127.0.0.1", port });
    const failed = (error: Error) => callback(error, null);
    socket.once("error", failed);
    socket.once("connect", () => {
      socket.removeListener("error", failed);
      callback(null, socket);
    });
  };
});

afterEach(async () => {
  server.closeAllConnections();
  await closeGuardedHttpAgents();
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  transport.connector = undefined;
  transport.oldDefault = false;
  vi.restoreAllMocks();
});

describe("guarded idle connection reuse", () => {
  it("keeps one real connection across a fallback-sized idle gap; old-default control reconnects with identical payloads", async () => {
    const measure = async (oldDefault: boolean) => {
      transport.oldDefault = oldDefault;
      const fetch = createGuardedHttpFetcher();
      const before = connections;
      const first = await (await fetch(`${url}/first`)).text();
      await sleep(5_250);
      const second = await (await fetch(`${url}/second`)).text();
      await closeGuardedHttpAgents();
      return { connections: connections - before, payloads: [first, second] };
    };
    const treatment = await measure(false);
    const control = await measure(true);
    expect(control).toEqual({ connections: 2, payloads: ["fixture", "fixture"] });
    expect(treatment).toEqual({ connections: 1, payloads: ["fixture", "fixture"] });
    expect(requests).toBe(4);
    expect(dns.resolve4).toHaveBeenCalledTimes(4);
    expect(dns.resolve6).toHaveBeenCalledTimes(4);
  }, 20_000);

  it("still honors a shorter server idle hint instead of forcing a ten-second minimum", async () => {
    hint = "timeout=1";
    const fetch = createGuardedHttpFetcher();
    expect(await (await fetch(`${url}/first`)).text()).toBe("fixture");
    expect(await (await fetch(`${url}/second`)).text()).toBe("fixture");
    expect(connections).toBe(2);
  });

  it("revalidates both DNS families before reusing a warm socket and blocks a newly private address", async () => {
    const fetch = createGuardedHttpFetcher();
    await (await fetch(`${url}/first`)).text();
    vi.mocked(dns.resolve4).mockResolvedValueOnce(["127.0.0.1"] as never);
    await expect(fetch(`${url}/second`)).rejects.toBeInstanceOf(BlockedFetchUrlError);
    expect(requests).toBe(1);
    expect(dns.resolve4).toHaveBeenCalledTimes(2);
    expect(dns.resolve6).toHaveBeenCalledTimes(2);
  });

  it("does not reuse a socket across different origins", async () => {
    const fetch = createGuardedHttpFetcher();
    await (await fetch(`${url}/first`)).text();
    await (await fetch(`${url.replace("public.example", "other.example")}/second`)).text();
    expect(connections).toBe(2);
  });

  it("preserves caller cancellation on a warm origin", async () => {
    const fetch = createGuardedHttpFetcher();
    await (await fetch(`${url}/first`)).text();
    const controller = new AbortController();
    const seen = new Promise<void>((resolve) => {
      onStall = resolve;
    });
    const pending = fetch(`${url}/stall`, { signal: controller.signal }).catch((error: unknown) => error);
    await seen;
    const reason = new Error("fixture caller cancelled");
    controller.abort(reason);
    expect(await pending).toBe(reason);
  });

  it("closes idle sockets promptly on explicit shutdown rather than waiting for retention expiry", async () => {
    const fetch = createGuardedHttpFetcher();
    await (await fetch(`${url}/first`)).text();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const closed = await Promise.race([
        closeGuardedHttpAgents().then(() => true),
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(false), 2_000);
        }),
      ]);
      expect(closed).toBe(true);
    } finally {
      clearTimeout(timer);
    }
  });
});
