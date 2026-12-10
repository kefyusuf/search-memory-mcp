import { EventEmitter } from "node:events";
import { connect as connectSocket } from "node:net";
import type { Browser, BrowserContext } from "playwright";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BrowserManager } from "../runtime/browser-manager.js";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

async function proxyIsClosed(url: string): Promise<boolean> {
  return await new Promise((resolve, reject) => {
    const { port } = new URL(url);
    const socket = connectSocket({ host: "127.0.0.1", port: Number(port) });
    socket.once("connect", () => {
      socket.destroy();
      resolve(false);
    });
    socket.once("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "ECONNREFUSED") resolve(true);
      else reject(error);
    });
  });
}

describe("BrowserManager guarded Chromium shutdown", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("waits for a pending guarded context, then closes its proxy without leaking it", async () => {
    const gate = deferred<BrowserContext>();
    const contextClose = vi.fn(async () => {});
    const ctxEmitter = new EventEmitter();
    const context = {
      close: contextClose,
      once: ctxEmitter.once.bind(ctxEmitter),
    } as unknown as BrowserContext;
    let allocatedProxyUrl = "";
    const newContext = vi.fn(async (options: { proxy: { server: string } }) => {
      allocatedProxyUrl = options.proxy.server;
      return await gate.promise;
    });
    const browserClose = vi.fn(async () => {});
    const browserEmitter = new EventEmitter();
    const browser = {
      newContext,
      close: browserClose,
      once: browserEmitter.once.bind(browserEmitter),
    } as unknown as Browser;

    const manager = new BrowserManager({
      isolatedContext: false,
      autoInstall: false,
      launch: async () => browser,
    });

    const pending = manager.acquireContext();
    const observedPending = pending.then(
      () => ({ fulfilled: true }),
      (error: Error) => ({ fulfilled: false, message: error.message }),
    );
    await vi.waitFor(() => expect(newContext).toHaveBeenCalledOnce());
    expect(allocatedProxyUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);

    // Simulate shutdown between beginning context allocation and completion.
    const stopping = manager.close();
    gate.resolve(context);
    await stopping;
    const outcome = await observedPending;
    expect(outcome).toMatchObject({ fulfilled: false, message: "Browser is shutting down" });
    expect(contextClose).toHaveBeenCalledOnce();
    expect(browserClose).toHaveBeenCalledOnce();
    expect(await proxyIsClosed(allocatedProxyUrl)).toBe(true);

    // Later fetches must not start a fresh, unproxied browser context.
    await expect(manager.acquireContext()).rejects.toThrow("Browser is shutting down");
    expect(newContext).toHaveBeenCalledOnce();
  });

  it("still closes the browser and proxy when in-flight context startup rejects", async () => {
    const browserClose = vi.fn(async () => {});
    const browserEmitter = new EventEmitter();
    const gate = deferred<BrowserContext>();
    let allocatedProxyUrl = "";
    const newContext = vi.fn(async (options: { proxy: { server: string } }) => {
      allocatedProxyUrl = options.proxy.server;
      return await gate.promise;
    });
    const browser = {
      newContext,
      close: browserClose,
      once: browserEmitter.once.bind(browserEmitter),
    } as unknown as Browser;

    const manager = new BrowserManager({
      isolatedContext: false,
      autoInstall: false,
      launch: async () => browser,
    });

    const pending = manager.acquireContext().catch(() => {});
    await vi.waitFor(() => expect(newContext).toHaveBeenCalledOnce());
    const stopping = manager.close();
    gate.reject(new Error("context launch failed"));
    await expect(stopping).resolves.toBeUndefined();
    await pending;
    expect(browserClose).toHaveBeenCalledOnce();
    expect(await proxyIsClosed(allocatedProxyUrl)).toBe(true);
  });
});
