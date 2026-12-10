import { existsSync } from "node:fs";
import { chromium, type Browser, type BrowserContext } from "playwright";
import { installChromium, launchWithAutoInstall } from "../browser-launcher.js";
import { BROWSER_USER_AGENT } from "../providers/shared.js";
import {
  startBrowserEgressProxy,
  type BrowserEgressProxy,
  type BrowserEgressProxyOptions,
} from "../security/browser-egress-proxy.js";

const DEFAULT_USER_AGENT = BROWSER_USER_AGENT;
const DEFAULT_MAX_CONCURRENT_PAGES = 8;

export type BrowserContextLease = {
  context: BrowserContext;
  /** Release the concurrency slot (and close the context when running in isolated mode). */
  release(): Promise<void>;
};

export type BrowserManagerOptions = {
  /** Create an isolated ephemeral BrowserContext per fetch (required for hosted multi-tenant mode). */
  isolatedContext: boolean;
  /** Allow runtime Playwright auto-install when the binary is missing (local mode only). */
  autoInstall: boolean;
  /** Maximum concurrent browser page/context leases (default: 8). */
  maxConcurrentPages?: number;
  userAgent?: string;
  proxyOptions?: BrowserEgressProxyOptions;
  /** Injectable Chromium launch function (defaults to Playwright chromium.launch). */
  launch?: () => Promise<Browser>;
  /** Injectable Chromium installer (defaults to installChromium; used only when autoInstall is true). */
  install?: () => Promise<void>;
  /** Injectable executable availability probe (defaults to existsSync(chromium.executablePath())). */
  checkExecutable?: () => boolean;
};

/**
 * Shared Playwright Chromium + authenticated egress proxy lifecycle manager.
 *
 * - Single-flight launch prevents duplicate orphaned Chromium processes under concurrent load.
 * - Bounded concurrency semaphore limits active pages/contexts.
 * - `isolatedContext: true` gives every hosted fetch a fresh ephemeral BrowserContext
 *   (no cross-tenant cookies, storage, or HTTP cache) closed in `release()`.
 * - Listens to `browser.on("disconnected")` and `context.on("close")` so crashes recover cleanly.
 */
export class BrowserManager {
  private readonly isolatedContext: boolean;
  private readonly autoInstall: boolean;
  private readonly maxConcurrentPages: number;
  private readonly userAgent: string;
  private readonly proxyOptions: BrowserEgressProxyOptions | undefined;
  private readonly launchFn: () => Promise<Browser>;
  private readonly installFn: () => Promise<void>;
  private readonly checkExecutableFn: () => boolean;

  private browser: Browser | null = null;
  private browserLaunch: Promise<Browser> | null = null;
  private proxy: BrowserEgressProxy | null = null;
  private proxyLaunch: Promise<BrowserEgressProxy> | null = null;
  private persistentContext: BrowserContext | null = null;
  private persistentContextLaunch: Promise<BrowserContext> | null = null;
  private readonly activeEphemeralContexts = new Set<BrowserContext>();

  private activeLeases = 0;
  private readonly waiters: Array<{ resolve: () => void; reject: (error: Error) => void }> = [];
  private shuttingDown = false;

  constructor(options: BrowserManagerOptions) {
    const maxPages = options.maxConcurrentPages ?? DEFAULT_MAX_CONCURRENT_PAGES;
    if (!Number.isSafeInteger(maxPages) || maxPages <= 0) {
      throw new Error(`maxConcurrentPages must be a positive safe integer, got ${maxPages}`);
    }
    this.isolatedContext = options.isolatedContext;
    this.autoInstall = options.autoInstall;
    this.maxConcurrentPages = maxPages;
    this.userAgent = options.userAgent ?? DEFAULT_USER_AGENT;
    this.proxyOptions = options.proxyOptions;
    this.launchFn =
      options.launch ??
      (() =>
        chromium.launch({
          headless: true,
          args: [
            "--disable-quic",
            "--disable-background-networking",
            "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
          ],
        }));
    this.installFn = options.install ?? installChromium;
    this.checkExecutableFn = options.checkExecutable ?? (() => existsSync(chromium.executablePath()));
  }

  /** Fail-fast startup check for hosted mode where runtime auto-install is disabled. */
  assertAvailable(): void {
    if (!this.checkExecutableFn()) {
      throw new Error(
        "Chromium executable is unavailable. Install Playwright Chromium (`npx playwright install chromium`) before starting the hosted server.",
      );
    }
  }

  isRunning(): boolean {
    return this.browser !== null;
  }

  private async acquireSlot(): Promise<() => void> {
    if (this.shuttingDown) throw new Error("Browser is shutting down");
    if (this.activeLeases >= this.maxConcurrentPages) {
      await new Promise<void>((resolve, reject) => {
        this.waiters.push({ resolve, reject });
      });
      if (this.shuttingDown) throw new Error("Browser is shutting down");
    }
    this.activeLeases += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.activeLeases -= 1;
      const next = this.waiters.shift();
      if (next) next.resolve();
    };
  }

  private async ensureProxy(): Promise<BrowserEgressProxy> {
    if (this.shuttingDown) throw new Error("Browser is shutting down");
    if (this.proxy) return this.proxy;
    this.proxyLaunch ??= startBrowserEgressProxy(undefined, {
      requireAuth: true,
      ...this.proxyOptions,
    })
      .then((started) => {
        this.proxy = started;
        return started;
      })
      .finally(() => {
        this.proxyLaunch = null;
      });
    const proxy = await this.proxyLaunch;
    if (this.shuttingDown) {
      await this.closeProxy();
      throw new Error("Browser is shutting down");
    }
    return proxy;
  }

  private async ensureBrowser(): Promise<Browser> {
    if (this.shuttingDown) throw new Error("Browser is shutting down");
    if (this.browser) return this.browser;
    this.browserLaunch ??= (this.autoInstall ? launchWithAutoInstall(this.launchFn, this.installFn) : this.launchFn())
      .then((launched) => {
        this.browser = launched;
        launched.once?.("disconnected", () => {
          if (this.browser === launched) {
            this.browser = null;
            this.persistentContext = null;
            void this.closeProxy();
          }
        });
        return launched;
      })
      .finally(() => {
        this.browserLaunch = null;
      });
    const browser = await this.browserLaunch;
    if (this.shuttingDown) {
      try {
        await browser.close();
      } catch {
        /* already closed */
      }
      if (this.browser === browser) this.browser = null;
      throw new Error("Browser is shutting down");
    }
    return browser;
  }

  private buildContextOptions(proxy: BrowserEgressProxy) {
    return {
      userAgent: this.userAgent,
      proxy: {
        server: proxy.url,
        bypass: "<-loopback>",
        ...(proxy.credentials ? { username: proxy.credentials.username, password: proxy.credentials.password } : {}),
      },
      serviceWorkers: "block" as const,
    };
  }

  private async ensurePersistentContext(): Promise<BrowserContext> {
    if (this.shuttingDown) throw new Error("Browser is shutting down");
    if (this.persistentContext) return this.persistentContext;
    this.persistentContextLaunch ??= (async () => {
      const [browser, proxy] = await Promise.all([this.ensureBrowser(), this.ensureProxy()]);
      const context = await browser.newContext(this.buildContextOptions(proxy));
      if (this.shuttingDown) {
        await context.close().catch(() => {
          /* ignore close errors during shutdown */
        });
        throw new Error("Browser is shutting down");
      }
      context.once?.("close", () => {
        if (this.persistentContext === context) this.persistentContext = null;
      });
      this.persistentContext = context;
      return context;
    })().finally(() => {
      this.persistentContextLaunch = null;
    });
    return this.persistentContextLaunch;
  }

  async acquireContext(): Promise<BrowserContextLease> {
    const releaseSlot = await this.acquireSlot();
    try {
      if (this.isolatedContext) {
        const [browser, proxy] = await Promise.all([this.ensureBrowser(), this.ensureProxy()]);
        const context = await browser.newContext(this.buildContextOptions(proxy));
        if (this.shuttingDown) {
          await context.close().catch(() => {
            /* ignore close errors during shutdown */
          });
          throw new Error("Browser is shutting down");
        }
        this.activeEphemeralContexts.add(context);
        let released = false;
        return {
          context,
          release: async () => {
            if (released) return;
            released = true;
            this.activeEphemeralContexts.delete(context);
            try {
              await context.close();
            } catch {
              /* already closed */
            } finally {
              releaseSlot();
            }
          },
        };
      }

      const context = await this.ensurePersistentContext();
      let released = false;
      return {
        context,
        release: async () => {
          if (released) return;
          released = true;
          releaseSlot();
        },
      };
    } catch (error) {
      releaseSlot();
      throw error;
    }
  }

  private async closeProxy(): Promise<void> {
    const active = this.proxy;
    this.proxy = null;
    if (!active) return;
    try {
      await active.close();
    } catch (error) {
      console.error("Error stopping browser egress proxy:", error);
    }
  }

  async close(): Promise<void> {
    this.shuttingDown = true;
    for (const waiter of this.waiters.splice(0)) {
      waiter.reject(new Error("Browser is shutting down"));
    }
    try {
      await this.persistentContextLaunch;
    } catch {
      /* in-flight context launch failed */
    }
    try {
      await this.browserLaunch;
    } catch {
      /* in-flight browser launch failed */
    }
    try {
      await this.proxyLaunch;
    } catch {
      /* in-flight proxy launch failed */
    }

    for (const context of [...this.activeEphemeralContexts]) {
      this.activeEphemeralContexts.delete(context);
      try {
        await context.close();
      } catch {
        /* already closed */
      }
    }
    if (this.persistentContext) {
      const ctx = this.persistentContext;
      this.persistentContext = null;
      try {
        await ctx.close();
      } catch {
        /* already closed */
      }
    }
    await this.closeProxy();
    if (this.browser) {
      const activeBrowser = this.browser;
      this.browser = null;
      try {
        await activeBrowser.close();
      } catch {
        /* already closed */
      }
    }
  }
}
