import { EventEmitter } from "node:events";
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

function createFakeBrowser() {
  const emitter = new EventEmitter();
  const contexts: Array<{
    context: BrowserContext;
    options: unknown;
    close: ReturnType<typeof vi.fn>;
    emitter: EventEmitter;
  }> = [];
  const close = vi.fn(async () => {
    emitter.emit("disconnected");
  });
  const newContext = vi.fn(async (options: unknown) => {
    const ctxEmitter = new EventEmitter();
    const ctxClose = vi.fn(async () => {
      ctxEmitter.emit("close");
    });
    const context = {
      close: ctxClose,
      on: ctxEmitter.on.bind(ctxEmitter),
      once: ctxEmitter.once.bind(ctxEmitter),
      off: ctxEmitter.off.bind(ctxEmitter),
    } as unknown as BrowserContext;
    contexts.push({ context, options, close: ctxClose, emitter: ctxEmitter });
    return context;
  });
  const browser = {
    newContext,
    close,
    isConnected: () => true,
    on: emitter.on.bind(emitter),
    once: emitter.once.bind(emitter),
    off: emitter.off.bind(emitter),
  } as unknown as Browser;
  return { browser, emitter, newContext, close, contexts };
}

describe("issue #171: BrowserManager", () => {
  const managers: BrowserManager[] = [];

  afterEach(async () => {
    for (const manager of managers.splice(0)) {
      await manager.close();
    }
    vi.restoreAllMocks();
  });

  it("deduplicates concurrent Chromium launches (single-flight protection)", async () => {
    const launchGate = deferred<Browser>();
    const fake = createFakeBrowser();
    const launch = vi.fn(() => launchGate.promise);

    const manager = new BrowserManager({
      launch,
      isolatedContext: true,
      autoInstall: false,
      maxConcurrentPages: 4,
    });
    managers.push(manager);

    const p1 = manager.acquireContext();
    const p2 = manager.acquireContext();
    const p3 = manager.acquireContext();

    await vi.waitFor(() => expect(launch).toHaveBeenCalledTimes(1));
    launchGate.resolve(fake.browser);

    const [l1, l2, l3] = await Promise.all([p1, p2, p3]);
    expect(launch).toHaveBeenCalledTimes(1);
    expect(l1.context).not.toBe(l2.context);
    expect(l2.context).not.toBe(l3.context);
    // All contexts share the authenticated loopback proxy.
    for (const created of fake.contexts) {
      const opts = created.options as {
        proxy?: { server: string; username?: string; password?: string; bypass?: string };
        serviceWorkers?: string;
      };
      expect(opts.serviceWorkers).toBe("block");
      expect(opts.proxy?.bypass).toBe("<-loopback>");
      expect(opts.proxy?.username).toBeTruthy();
      expect(opts.proxy?.password).toBeTruthy();
    }

    await Promise.all([l1.release(), l2.release(), l3.release()]);
    for (const created of fake.contexts) {
      expect(created.close).toHaveBeenCalledTimes(1);
    }
  });

  it("enforces maxConcurrentPages semaphore and queues excess callers until release", async () => {
    const fake = createFakeBrowser();
    const manager = new BrowserManager({
      launch: async () => fake.browser,
      isolatedContext: true,
      autoInstall: false,
      maxConcurrentPages: 2,
    });
    managers.push(manager);

    const l1 = await manager.acquireContext();
    const l2 = await manager.acquireContext();

    let thirdResolved = false;
    const thirdPromise = manager.acquireContext().then((lease) => {
      thirdResolved = true;
      return lease;
    });

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(thirdResolved).toBe(false);

    await l1.release();
    const l3 = await thirdPromise;
    expect(thirdResolved).toBe(true);
    await Promise.all([l2.release(), l3.release()]);
  });

  it("recovers cleanly after a Chromium crash/disconnect event", async () => {
    const first = createFakeBrowser();
    const second = createFakeBrowser();
    const launch = vi.fn().mockResolvedValueOnce(first.browser).mockResolvedValueOnce(second.browser);

    const manager = new BrowserManager({
      launch,
      isolatedContext: false,
      autoInstall: false,
    });
    managers.push(manager);

    const lease1 = await manager.acquireContext();
    expect(lease1.context).toBe(first.contexts[0].context);
    await lease1.release();

    // Simulate unexpected Chromium crash.
    first.emitter.emit("disconnected");

    const lease2 = await manager.acquireContext();
    expect(launch).toHaveBeenCalledTimes(2);
    expect(lease2.context).toBe(second.contexts[0].context);
    await lease2.release();
  });

  it("fails fast on hosted preflight when Chromium executable is missing and never runs auto-install", async () => {
    const install = vi.fn(async () => {});
    const launch = vi.fn(async () => {
      throw new Error("Executable doesn't exist at /missing/chrome");
    });

    const manager = new BrowserManager({
      launch,
      install,
      isolatedContext: true,
      autoInstall: false,
      checkExecutable: () => false,
    });
    managers.push(manager);

    expect(() => manager.assertAvailable()).toThrow(/Chromium/i);
    await expect(manager.acquireContext()).rejects.toThrow(/Executable doesn't exist/);
    expect(install).not.toHaveBeenCalled();
  });
});
