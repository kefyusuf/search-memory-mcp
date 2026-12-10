import { normalizePublishedDate } from "./documents/dates.js";
import { removeHiddenElements, removeInvisibleCharacters } from "./security/untrusted.js";
import { extractDocument } from "./documents/extract.js";
import { Readability } from "@mozilla/readability";
import { JSDOM } from "jsdom";
import { LRUCache } from "lru-cache";
import type { BrowserContext, Response as PlaywrightResponse } from "playwright";
import type { BrowserContextLease } from "./runtime/browser-manager.js";
import { interceptBoundedMainDocument, type BoundedDocumentInterceptor } from "./security/bounded-chromium-document.js";
import TurndownService from "turndown";
import iconv from "iconv-lite";
import type { SearchIntent } from "./search/intent.js";
import type { SemanticCache } from "./cache/semantic-cache.js";
import { validatePublicHttpUrl } from "./ssrf.js";
import { guardedHttpFetch, isGuardedFetchRejection } from "./security/guarded-fetch.js";
import { parseEnvBool } from "./runtime/env.js";
import { logEvent, redactUrl } from "./observability/logger.js";
import { combineTimeoutSignal, InvocationError, throwIfAborted } from "./runtime/request-context.js";
import { SingleFlight } from "./runtime/single-flight.js";
import { HostCooldownTracker, parseRetryAfterMs } from "./security/politeness.js";
import { RobotsChecker } from "./security/robots.js";

type WaitUntilMode = "domcontentloaded" | "networkidle";

export type FetchArticle = {
  url: string;
  title: string;
  content: string;
  fullText: string;
  /** Publication date (YYYY-MM-DD) found in the page or document metadata. */
  publishedAt?: string;
};

type FetchFailure = {
  kind: "error";
  reason: "fetch_failed" | "parse_failed" | "blocked_url";
};

type FetchArticleResult = {
  kind: "article";
  article: FetchArticle;
  source: "http" | "playwright" | "page-cache" | "github-raw" | "rss" | "reader";
};

/** Internal-only browser terminal outcome: never exposed via FetchContentResult. */
type BrowserFetchResult =
  | FetchArticleResult
  | FetchFailure
  | {
      kind: "terminal_browser_failure";
      cause: "oversize" | "interception_failed";
    };

type HttpFetchResult =
  | { kind: "html"; html: string; buffer: Buffer }
  | { kind: "rss"; url: string; text: string }
  | { kind: "document"; data: Uint8Array; contentType: string; url: string }
  | { kind: "response_too_large" }
  | { kind: "rate_limited" }
  | { kind: "blocked" }
  | null;

type TextFetchResult =
  | { kind: "text"; url: string; text: string; contentType: string }
  | { kind: "response_too_large" }
  | { kind: "blocked" }
  | null;

/** Strips invisible characters from everything an article hands to the model. */
function sanitizeArticle(article: FetchArticle): void {
  article.title = removeInvisibleCharacters(article.title);
  article.content = removeInvisibleCharacters(article.content);
  article.fullText = removeInvisibleCharacters(article.fullText);
}

export type FetchContentResult =
  | {
      kind: "content";
      text: string;
      source: "content-cache" | "http" | "playwright" | "github-raw" | "rss" | "reader";
      /** When the text was fetched from the web (ISO 8601); for cache hits, the original fetch. */
      fetchedAt: string;
      /** Publication date (YYYY-MM-DD) found in the page or document, when present. */
      publishedAt?: string;
    }
  | FetchFailure;

type ContentFetcherOptions = {
  cache: SemanticCache;
  /** Legacy callback returning a persistent BrowserContext (used by tests). */
  getBrowserContext?: () => Promise<BrowserContext>;
  /** Lease-based context acquisition supporting ephemeral per-fetch isolation and concurrency limits. */
  acquireBrowserContext?: () => Promise<BrowserContextLease>;
  fetchWaitUntil: WaitUntilMode;
  detectIntent?: ((text: string) => Promise<SearchIntent>) | null;
  maxContentChars?: number;
  /** Largest PDF/DOCX/EPUB response downloaded for extraction (default 25 MB). */
  maxDocumentBytes?: number;
  /** Maximum decoded HTML response bytes before parsing (default 8 MiB). */
  maxHtmlBytes?: number;
  /** Maximum decoded GitHub Raw/RSS and opt-in reader response bytes (default 8 MiB). */
  maxTextBytes?: number;
  forcePlaywright?: () => boolean;
  /**
   * Optional reader service used as a last resort, called as `${readerFallbackUrl}${pageUrl}`
   * (for example https://markdown.new/). It sends the page URL to that third party, so it is
   * off unless configured.
   */
  readerFallbackUrl?: string | undefined;
  /** Optional caller-owned per-scope in-memory page cache; close() will not clear it. */
  pageCache?: LRUCache<string, FetchArticle>;
  /** Optional prefix when sharing a single byte-bounded pageCache across scopes. */
  pageCacheKeyPrefix?: string;
  /** Honor RFC 9309 robots.txt rules before fetching pages (default true in hosted mode). */
  respectRobotsTxt?: boolean;
  /** Optional shared RobotsChecker instance. */
  robotsChecker?: RobotsChecker;
  /** Optional shared per-host cooldown tracker for 429/Retry-After responses. */
  hostCooldowns?: HostCooldownTracker;
};

const DOCUMENT_CONTENT_TYPES =
  /^(application\/pdf|application\/vnd\.openxmlformats-officedocument\.wordprocessingml\.document|application\/epub\+zip)\b/i;
const DOCUMENT_EXTENSIONS = /\.(pdf|docx|epub)$/i;

/** Document responses are recognized by content type, or by extension when served as a generic binary. */
function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

const BROWSER_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36",
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "Accept-Language": "en-US,en;q=0.9",
};
const PLAIN_HEADERS = { Accept: "*/*" };
const CHALLENGE_STATUSES = new Set([403, 503]);

function httpGet(url: string, headers: Record<string, string>, signal?: AbortSignal): Promise<Response> {
  return guardedHttpFetch(url, { headers, signal: combineTimeoutSignal(10000, signal) });
}

function isDocumentResponse(contentType: string, url: string): boolean {
  if (DOCUMENT_CONTENT_TYPES.test(contentType)) return true;
  const generic = contentType === "" || /^(application\/octet-stream|binary\/octet-stream)\b/i.test(contentType);
  return generic && DOCUMENT_EXTENSIONS.test(new URL(url).pathname);
}

/** Reads at most maxBytes of a body; null when the declared or actual size is larger. */
async function cancelBodyQuietly(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    /* ignore stream cancel errors on discarded HTTP responses */
  }
}

async function readLimitedBody(response: Response, maxBytes: number, signal?: AbortSignal): Promise<Uint8Array | null> {
  throwIfAborted(signal);
  const declared = Number(response.headers.get("content-length"));
  // Node fetch may transparently decode gzip/br while retaining the compressed
  // Content-Length. Only trust the declared length for unencoded bodies; the
  // stream check below always enforces the decoded-byte limit.
  if (!response.headers.has("content-encoding") && Number.isFinite(declared) && declared > maxBytes) {
    await cancelBodyQuietly(response);
    return null;
  }
  if (!response.body) return new Uint8Array(await response.arrayBuffer());

  const reader = response.body.getReader();
  const onAbort = () => {
    void reader.cancel().catch(() => {
      /* ignore reader cancel errors during abort */
    });
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      throwIfAborted(signal);
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {
          /* ignore reader cancel errors on size cap overflow */
        });
        return null;
      }
      chunks.push(value);
    }
  } finally {
    signal?.removeEventListener("abort", onAbort);
  }
  throwIfAborted(signal);
  const data = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    data.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return data;
}

/**
 * Validates and normalizes an optional reader fallback URL prefix.
 * Requires `https:`, rejects embedded credentials, and returns `undefined` when unset.
 */
export function validateReaderFallbackUrl(
  raw: string | undefined,
  envName: string = "READER_FALLBACK_URL",
): string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`${envName} must be a valid https:// URL prefix`);
  }

  if (parsed.protocol !== "https:") {
    throw new Error(`${envName} must use https:// (got ${parsed.protocol})`);
  }
  if (parsed.username || parsed.password) {
    throw new Error(`${envName} must not contain embedded credentials`);
  }
  if (parsed.hash) {
    throw new Error(`${envName} must not contain a URL fragment`);
  }

  return parsed.toString();
}

export class ContentFetcher {
  private static readonly MAX_HTTP_REDIRECTS = 5;

  private readonly cache: SemanticCache;
  private readonly acquireBrowserContext: () => Promise<BrowserContextLease>;
  private readonly fetchWaitUntil: WaitUntilMode;
  private readonly detectIntent: ((text: string) => Promise<SearchIntent>) | null;
  private readonly maxContentChars: number;
  private readonly maxDocumentBytes: number;
  private readonly maxHtmlBytes: number;
  private readonly maxTextBytes: number;
  private readonly forcePlaywright: () => boolean;
  private readonly readerFallbackUrl: string | null;
  private readonly turndown: TurndownService;
  private readonly pageCache: LRUCache<string, FetchArticle>;
  private readonly ownsPageCache: boolean;
  private readonly pageCacheKeyPrefix: string;
  private readonly inflightFetches = new SingleFlight<FetchContentResult>();
  private readonly respectRobotsTxt: boolean;
  private readonly robotsChecker: RobotsChecker;
  private readonly hostCooldowns: HostCooldownTracker;
  private readonly negativeProbes = new LRUCache<string, true>({ max: 500, ttl: 10 * 60 * 1000 });

  constructor(options: ContentFetcherOptions) {
    this.cache = options.cache;
    if (options.acquireBrowserContext) {
      this.acquireBrowserContext = options.acquireBrowserContext;
    } else if (options.getBrowserContext) {
      const legacyGet = options.getBrowserContext;
      this.acquireBrowserContext = async () => ({
        context: await legacyGet(),
        release: async () => {
          /* legacy persistent browser context is owned by caller */
        },
      });
    } else {
      throw new Error("ContentFetcher requires acquireBrowserContext or getBrowserContext");
    }
    this.fetchWaitUntil = options.fetchWaitUntil;
    this.detectIntent = options.detectIntent ?? null;
    this.maxContentChars = options.maxContentChars ?? 50_000;
    this.maxDocumentBytes = options.maxDocumentBytes ?? 25 * 1024 * 1024;
    this.maxHtmlBytes = options.maxHtmlBytes ?? 8 * 1024 * 1024;
    if (!Number.isSafeInteger(this.maxHtmlBytes) || this.maxHtmlBytes <= 0) {
      throw new Error("maxHtmlBytes must be a positive safe integer");
    }
    this.maxTextBytes = options.maxTextBytes ?? 8 * 1024 * 1024;
    if (!Number.isSafeInteger(this.maxTextBytes) || this.maxTextBytes <= 0) {
      throw new Error("maxTextBytes must be a positive safe integer");
    }
    this.forcePlaywright = options.forcePlaywright ?? (() => isEnabledEnvFlag(process.env.FORCE_PLAYWRIGHT));
    this.readerFallbackUrl = validateReaderFallbackUrl(options.readerFallbackUrl, "readerFallbackUrl") ?? null;
    this.turndown = new TurndownService({
      headingStyle: "atx",
      codeBlockStyle: "fenced",
      emDelimiter: "_",
    });
    this.ownsPageCache = !options.pageCache;
    this.pageCacheKeyPrefix = options.pageCacheKeyPrefix ?? "";
    this.respectRobotsTxt = options.respectRobotsTxt ?? false;
    this.robotsChecker = options.robotsChecker ?? new RobotsChecker();
    this.hostCooldowns = options.hostCooldowns ?? new HostCooldownTracker();
    this.pageCache =
      options.pageCache ??
      new LRUCache<string, FetchArticle>({
        max: 100,
        maxSize: 16 * 1024 * 1024,
        sizeCalculation: (article) =>
          Math.max(1, (article.fullText.length + article.content.length + article.title.length) * 2),
        ttl: 10 * 60 * 1000,
      });
  }

  close(): void {
    if (this.ownsPageCache) this.pageCache.clear();
  }

  async fetchContent(url: string, forceRefresh: boolean = false, signal?: AbortSignal): Promise<FetchContentResult> {
    throwIfAborted(signal);
    if (!forceRefresh) {
      const cached = await this.cache.getCachedContentEntry(url);
      throwIfAborted(signal);
      if (cached) {
        return {
          kind: "content",
          // Entries cached before sanitizing existed may still carry invisible characters.
          text: removeInvisibleCharacters(cached.content),
          source: "content-cache",
          fetchedAt: new Date(cached.fetchedAt).toISOString(),
          ...(cached.publishedAt ? { publishedAt: cached.publishedAt } : {}),
        };
      }
    }

    if (forceRefresh) {
      return this.fetchContentUncached(url, signal);
    }

    return this.inflightFetches.run(url, () => this.fetchContentUncached(url, signal));
  }

  private async fetchContentUncached(url: string, signal?: AbortSignal): Promise<FetchContentResult> {
    const result = await this.acquireArticle(url, {
      allowPageCache: false,
      persistContentCache: true,
      useConfiguredWaitUntil: true,
      signal,
    });

    if (result.kind === "error") {
      return result;
    }

    return {
      kind: "content",
      text: result.article.fullText,
      source: result.source === "page-cache" ? "http" : result.source,
      fetchedAt: new Date().toISOString(),
      ...(result.article.publishedAt ? { publishedAt: result.article.publishedAt } : {}),
    };
  }

  async fetchPage(url: string, signal?: AbortSignal): Promise<FetchArticle | null> {
    throwIfAborted(signal);
    const result = await this.acquireArticle(url, {
      allowPageCache: true,
      persistContentCache: false,
      useConfiguredWaitUntil: false,
      signal,
    });
    return result.kind === "article" ? result.article : null;
  }

  private async acquireArticle(
    url: string,
    options: {
      allowPageCache: boolean;
      persistContentCache: boolean;
      useConfiguredWaitUntil: boolean;
      signal?: AbortSignal | undefined;
    },
  ): Promise<FetchArticleResult | FetchFailure> {
    const { signal } = options;
    throwIfAborted(signal);
    if (!(await this.isFetchUrlAllowed(url))) {
      return { kind: "error", reason: "blocked_url" };
    }
    throwIfAborted(signal);

    if (this.respectRobotsTxt && !(await this.robotsChecker.isAllowed(url, signal))) {
      logEvent("info", "robots_txt_disallowed", { url: redactUrl(url) });
      return { kind: "error", reason: "blocked_url" };
    }
    throwIfAborted(signal);

    const targetHost = safeHostname(url);
    if (targetHost && this.hostCooldowns.isCoolingDown(targetHost)) {
      logEvent("info", "host_cooldown_active", { host: targetHost });
      return { kind: "error", reason: "fetch_failed" };
    }

    if (options.allowPageCache) {
      const cachedPage = this.pageCache.get(`${this.pageCacheKeyPrefix}${url}`);
      if (cachedPage) {
        logEvent("debug", "page_cache_hit", { url: redactUrl(url) });
        return {
          kind: "article",
          article: cachedPage,
          source: "page-cache",
        };
      }
    }

    if (!this.forcePlaywright()) {
      const fastPathResult = await this.fetchViaFastPath(url, signal);
      throwIfAborted(signal);
      if (fastPathResult?.kind === "blocked") {
        return { kind: "error", reason: "blocked_url" };
      }
      if (fastPathResult?.kind === "response_too_large") {
        return { kind: "error", reason: "fetch_failed" };
      }

      if (fastPathResult) {
        await this.persistArticle(fastPathResult.article, options);
        return fastPathResult;
      }

      const httpResult = await this.fetchViaHttp(url, signal);
      throwIfAborted(signal);
      if (httpResult?.kind === "blocked") {
        return { kind: "error", reason: "blocked_url" };
      }

      if (httpResult?.kind === "response_too_large" || httpResult?.kind === "rate_limited") {
        return { kind: "error", reason: "fetch_failed" };
      }

      if (httpResult?.kind === "rss") {
        const rssArticle = this.parseRssToArticle(httpResult.text, url, httpResult.url);
        if (rssArticle) {
          await this.persistArticle(rssArticle, options);
          return { kind: "article", article: rssArticle, source: "rss" };
        }
      }

      if (httpResult?.kind === "document") {
        // A browser cannot render document text better than the extractor, so no Playwright fallback.
        const documentArticle = await this.parseDocumentToArticle(httpResult);
        throwIfAborted(signal);
        if (!documentArticle) return { kind: "error", reason: "parse_failed" };
        await this.persistArticle(documentArticle, options);
        return { kind: "article", article: documentArticle, source: "http" };
      }

      if (httpResult?.kind === "html") {
        const parsedArticle = this.parseHtmlToArticle(httpResult.html, url);
        if (parsedArticle) {
          await this.persistArticle(parsedArticle, options);
          return {
            kind: "article",
            article: parsedArticle,
            source: "http",
          };
        }
      }
    }

    throwIfAborted(signal);
    if (!this.readerFallbackUrl) {
      // Preserve the existing exception behavior when no reader is configured.
      const browserResult = await this.fetchViaPlaywright(url, options);
      return browserResult.kind === "terminal_browser_failure"
        ? { kind: "error", reason: "fetch_failed" }
        : browserResult;
    }

    let browserResult: BrowserFetchResult;
    try {
      browserResult = await this.fetchViaPlaywright(url, options);
    } catch (error) {
      if (signal?.aborted || error instanceof InvocationError) throw error;
      logEvent("warn", "browser_fetch_failed", { url: redactUrl(url), error });
      browserResult = { kind: "error", reason: "fetch_failed" };
    }
    throwIfAborted(signal);
    // Terminal CDP enforcement failures must never be re-fetched via an opt-in
    // third-party reader. Only ordinary browser failures are reader-eligible.
    if (browserResult.kind === "terminal_browser_failure") {
      return { kind: "error", reason: "fetch_failed" };
    }
    if (
      browserResult.kind !== "error" ||
      browserResult.reason === "blocked_url" ||
      browserResult.reason === "parse_failed"
    ) {
      return browserResult;
    }

    const readerArticle = await this.fetchViaReader(this.readerFallbackUrl, url, signal);
    throwIfAborted(signal);
    if (!readerArticle) return browserResult;
    await this.persistArticle(readerArticle, options);
    return { kind: "article", article: readerArticle, source: "reader" };
  }

  /** Reader services answer with "Title: …", "URL Source: …" and "Markdown Content:" sections. */
  private async fetchViaReader(readerUrl: string, url: string, signal?: AbortSignal): Promise<FetchArticle | null> {
    try {
      throwIfAborted(signal);
      const readerOrigin = new URL(readerUrl).origin;
      let currentUrl = `${readerUrl}${url}`;
      let response: Response | null = null;
      for (let redirects = 0; redirects <= ContentFetcher.MAX_HTTP_REDIRECTS; redirects += 1) {
        throwIfAborted(signal);
        response = await guardedHttpFetch(currentUrl, {
          headers: { Accept: "text/plain, text/markdown;q=0.9, */*;q=0.1" },
          signal: combineTimeoutSignal(20_000, signal),
        });
        if (!isRedirectStatus(response.status)) break;
        const location = response.headers.get("location");
        await response.body?.cancel();
        if (!location || redirects === ContentFetcher.MAX_HTTP_REDIRECTS) return null;
        const nextUrl = new URL(location, currentUrl);
        if (nextUrl.protocol !== "https:" || nextUrl.origin !== readerOrigin) {
          console.error(`Blocked reader redirect to unexpected origin or protocol: ${nextUrl.origin}`);
          return null;
        }
        currentUrl = nextUrl.toString();
        response = null;
      }
      if (!response) return null;
      if (!response.ok) {
        // No need to retain an unsuccessful reader response's body.
        await cancelBodyQuietly(response);
        return null;
      }
      // The reader is an optional third-party transport: bound its decoded
      // response body before parsing or truncating the returned Markdown.
      const data = await readLimitedBody(response, this.maxTextBytes, signal);
      if (!data) return null;
      const body = new TextDecoder().decode(data).replace(/\r\n?/g, "\n");
      const marker = body.indexOf("Markdown Content:");
      const markdown = (marker >= 0 ? body.slice(marker + "Markdown Content:".length) : body).trim();
      if (markdown.length < 50) return null;
      const title = /^Title:[ \t]*(.+)$/m.exec(body)?.[1]?.trim() || url;
      const content = this.truncateContent(markdown);
      return { url, title, content, fullText: `# ${title}\n\n${content}` };
    } catch (error) {
      if (signal?.aborted) throw new InvocationError("cancelled");
      logEvent("warn", "reader_fallback_failed", { url: redactUrl(url), error });
      return null;
    }
  }

  private async fetchViaPlaywright(
    url: string,
    options: {
      allowPageCache: boolean;
      persistContentCache: boolean;
      useConfiguredWaitUntil: boolean;
      signal?: AbortSignal | undefined;
    },
  ): Promise<BrowserFetchResult> {
    const { signal } = options;
    throwIfAborted(signal);
    const lease = await this.acquireBrowserContext();
    const { context } = lease;
    let page: Awaited<ReturnType<BrowserContext["newPage"]>> | null = null;
    let documentBudget: BoundedDocumentInterceptor | null = null;
    let pageClosedByAbort = false;
    const onAbort = () => {
      pageClosedByAbort = true;
      if (page) {
        void page.close().catch(() => {
          /* ignore close errors when tearing down aborted page */
        });
      }
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    try {
      throwIfAborted(signal);
      page = await context.newPage();
      if (signal?.aborted) {
        pageClosedByAbort = true;
        throw new InvocationError("cancelled");
      }
      let response: PlaywrightResponse | null;
      const waitUntil = options.useConfiguredWaitUntil ? this.fetchWaitUntil : "domcontentloaded";

      await page.route("**/*", async (route) => {
        if (signal?.aborted) {
          await route.abort("aborted").catch(() => {
            /* route may already be settled when abort fires */
          });
          return;
        }
        const requestUrl = route.request().url();
        if (await this.isFetchUrlAllowed(requestUrl)) {
          await route.continue();
          return;
        }

        logEvent("warn", "playwright_request_blocked", { url: redactUrl(requestUrl) });
        await route.abort("blockedbyclient");
      });

      // Intercept before navigation. If this page cannot enforce the CDP body
      // limit, fail closed; never fall through to the unbounded Response.body().
      try {
        documentBudget = await interceptBoundedMainDocument(context, page, this.maxHtmlBytes);
      } catch {
        if (signal?.aborted) throw new InvocationError("cancelled");
        return { kind: "terminal_browser_failure", cause: "interception_failed" };
      }

      throwIfAborted(signal);
      try {
        response = await page.goto(url, { waitUntil, timeout: 30000 });
      } catch (error) {
        if (signal?.aborted) throw new InvocationError("cancelled");
        await documentBudget.settle();
        // A failed/intercepted navigation often surfaces as a generic
        // net::ERR_FAILED. Preserve the terminal cause before retry/fallback.
        const terminalCause = documentBudget.terminal();
        if (terminalCause) {
          return { kind: "terminal_browser_failure", cause: terminalCause };
        }
        const shouldRetry =
          options.useConfiguredWaitUntil &&
          this.fetchWaitUntil === "networkidle" &&
          error instanceof Error &&
          error.name === "TimeoutError";

        if (!shouldRetry) throw error;

        logEvent("warn", "playwright_networkidle_timeout", { url: redactUrl(url) });
        // Never parse the previous navigation's successfully intercepted
        // bytes if a subsequent page.goto resolves without a captured body.
        documentBudget.resetForNavigation();
        try {
          response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
        } catch (retryError) {
          if (signal?.aborted) throw new InvocationError("cancelled");
          await documentBudget.settle();
          const retryTerminal = documentBudget.terminal();
          if (retryTerminal) {
            return { kind: "terminal_browser_failure", cause: retryTerminal };
          }
          throw retryError;
        }
      }

      throwIfAborted(signal);
      await documentBudget.settle();
      const settleTerminal = documentBudget.terminal();
      if (settleTerminal) {
        return { kind: "terminal_browser_failure", cause: settleTerminal };
      }
      // Complete CDP teardown before parsing/persisting. Teardown failure is
      // terminal and must never leave a successful cached article behind.
      await documentBudget.close();
      const closeTerminal = documentBudget.terminal();
      if (closeTerminal) {
        return { kind: "terminal_browser_failure", cause: closeTerminal };
      }
      const buffer = documentBudget.captured()?.body;
      if (!response || !buffer) {
        return { kind: "terminal_browser_failure", cause: "interception_failed" };
      }

      const article = this.parseHtmlToArticle(this.decodeHtmlBuffer(buffer), url);
      if (!article) {
        return { kind: "error", reason: "parse_failed" };
      }

      throwIfAborted(signal);
      await this.persistArticle(article, options);
      return {
        kind: "article",
        article,
        source: "playwright",
      };
    } catch {
      if (signal?.aborted) {
        throw new InvocationError("cancelled");
      }
      // Never hide an interception failure behind an ordinary reader-eligible
      // browser error, even when page.goto() or parsing subsequently rejects.
      const catchTerminal = documentBudget?.terminal();
      if (catchTerminal) {
        return { kind: "terminal_browser_failure", cause: catchTerminal };
      }
      return { kind: "error", reason: "fetch_failed" };
    } finally {
      signal?.removeEventListener("abort", onAbort);
      await documentBudget?.close();
      if (page && !pageClosedByAbort) {
        try {
          await page.close();
        } catch (error) {
          console.error("Error closing page:", error);
        }
      }
      await lease.release();
    }
  }

  private async persistArticle(
    article: FetchArticle,
    options: {
      allowPageCache: boolean;
      persistContentCache: boolean;
    },
  ): Promise<void> {
    sanitizeArticle(article);
    if (options.allowPageCache) {
      this.pageCache.set(`${this.pageCacheKeyPrefix}${article.url}`, article);
    }

    if (!options.persistContentCache) {
      return;
    }

    const intent = await this.detectArticleIntent(article);
    await this.cache.setCachedContent(article.url, article.fullText, article.title, intent, article.publishedAt);
  }

  private async fetchViaFastPath(
    url: string,
    signal?: AbortSignal,
  ): Promise<FetchArticleResult | { kind: "blocked" } | { kind: "response_too_large" } | null> {
    const githubArticle = await this.fetchGitHubRawArticle(url, signal);
    if (githubArticle === "blocked") return { kind: "blocked" };
    if (githubArticle === "response_too_large") return { kind: "response_too_large" };
    if (githubArticle) {
      return {
        kind: "article",
        article: githubArticle,
        source: "github-raw",
      };
    }

    const rssArticle = await this.fetchRssArticle(url, signal);
    if (rssArticle === "blocked") return { kind: "blocked" };
    if (rssArticle === "response_too_large") return { kind: "response_too_large" };
    if (rssArticle) {
      return {
        kind: "article",
        article: rssArticle,
        source: "rss",
      };
    }

    return null;
  }

  private async fetchGitHubRawArticle(
    url: string,
    signal?: AbortSignal,
  ): Promise<FetchArticle | "blocked" | "response_too_large" | null> {
    const candidates = toGitHubRawCandidates(url);
    if (candidates.length === 0) return null;

    for (const candidate of candidates) {
      throwIfAborted(signal);
      if (this.negativeProbes.has(candidate)) continue;
      const result = await this.fetchText(candidate, "text/markdown,text/plain,*/*", signal);
      if (result?.kind === "blocked") return "blocked";
      if (result?.kind === "response_too_large") return "response_too_large";
      if (!result || result.text.trim().length < 20) {
        this.negativeProbes.set(candidate, true);
        continue;
      }

      return this.parseMarkdownToArticle(result.text, url, result.url);
    }

    return null;
  }

  private async fetchRssArticle(
    url: string,
    signal?: AbortSignal,
  ): Promise<FetchArticle | "blocked" | "response_too_large" | null> {
    const candidates = toRssCandidates(url);
    if (candidates.length === 0) return null;

    for (const candidate of candidates) {
      throwIfAborted(signal);
      const result = await this.fetchText(
        candidate,
        "application/rss+xml,application/atom+xml,text/xml,application/xml,*/*",
        signal,
      );
      if (result?.kind === "blocked") return "blocked";
      if (result?.kind === "response_too_large") return "response_too_large";
      if (!result || !looksLikeFeed(result.text)) continue;

      const article = this.parseRssToArticle(result.text, url, result.url);
      if (article) return article;
    }

    return null;
  }

  private async detectArticleIntent(article: FetchArticle): Promise<SearchIntent | undefined> {
    if (!this.detectIntent) {
      return undefined;
    }

    return this.detectIntent(`${article.title} ${article.content.slice(0, 200)}`);
  }

  private truncateContent(markdown: string): string {
    return markdown.length > this.maxContentChars
      ? `${markdown.slice(0, this.maxContentChars)}\n\n_[Content truncated at 50,000 characters]_`
      : markdown;
  }

  private async parseDocumentToArticle(document: {
    data: Uint8Array;
    contentType: string;
    url: string;
  }): Promise<FetchArticle | null> {
    const filename = safeDecode(new URL(document.url).pathname.split("/").pop() ?? "");
    try {
      const extracted = await extractDocument(
        { data: document.data, contentType: document.contentType, filename },
        { maxBytes: this.maxDocumentBytes },
      );
      if (!extracted.text) return null;
      const title = extracted.title || filename || document.url;
      const content = this.truncateContent(extracted.text);
      return {
        url: document.url,
        title,
        content,
        fullText: `# ${title}\n\n${content}`,
        ...(extracted.publishedAt ? { publishedAt: extracted.publishedAt } : {}),
      };
    } catch (error) {
      logEvent("warn", "document_extraction_failed", { url: redactUrl(document.url), error });
      return null;
    }
  }

  private parseHtmlToArticle(html: string, url: string): FetchArticle | null {
    const dom = new JSDOM(html, { url });
    try {
      // Hidden text is a common carrier for injected instructions; readers never see it.
      removeHiddenElements(dom.window.document);
      const reader = new Readability(dom.window.document);
      const article = reader.parse();
      if (!article?.content || article.content.length <= 200) {
        return null;
      }

      const content = this.truncateContent(this.turndown.turndown(article.content));
      const title = article.title || "Untitled Page";
      const publishedAt = normalizePublishedDate(article.publishedTime);

      return {
        url,
        title,
        content,
        fullText: `# ${title}\n\n${content}`,
        ...(publishedAt ? { publishedAt } : {}),
      };
    } finally {
      dom.window.close();
    }
  }

  private async fetchViaHttp(url: string, signal?: AbortSignal): Promise<HttpFetchResult> {
    let currentUrl = url;

    try {
      for (let redirectCount = 0; redirectCount <= ContentFetcher.MAX_HTTP_REDIRECTS; redirectCount += 1) {
        throwIfAborted(signal);
        if (!(await this.isFetchUrlAllowed(currentUrl))) {
          return { kind: "blocked" };
        }
        throwIfAborted(signal);

        let response = await httpGet(currentUrl, BROWSER_HEADERS, signal);
        const retryAfterMs = parseRetryAfterMs(response.headers.get("retry-after"));
        if (response.status === 429 || (CHALLENGE_STATUSES.has(response.status) && retryAfterMs !== null)) {
          const host = safeHostname(currentUrl);
          if (host) this.hostCooldowns.setCooldown(host, retryAfterMs ?? 60_000);
          await cancelBodyQuietly(response);
          return { kind: "rate_limited" };
        }
        if (CHALLENGE_STATUSES.has(response.status)) {
          // Bot challenges (e.g. Cloudflare) often target a browser User-Agent that lacks
          // the rest of a real browser's fingerprint; a plain client may be let through.
          const plain = await httpGet(currentUrl, PLAIN_HEADERS, signal);
          if (!CHALLENGE_STATUSES.has(plain.status)) {
            await cancelBodyQuietly(response);
            response = plain;
          } else {
            await cancelBodyQuietly(plain);
          }
        }

        if (isRedirectStatus(response.status)) {
          const location = response.headers.get("location");
          await cancelBodyQuietly(response);
          if (!location) return null;

          const nextUrl = new URL(location, currentUrl).toString();
          if (!(await this.isFetchUrlAllowed(nextUrl))) {
            logEvent("warn", "http_redirect_blocked", { url: redactUrl(nextUrl) });
            return { kind: "blocked" };
          }

          currentUrl = nextUrl;
          continue;
        }

        const contentType = response.headers.get("content-type") ?? "";
        if (response.ok && isDocumentResponse(contentType, currentUrl)) {
          const data = await readLimitedBody(response, this.maxDocumentBytes, signal);
          return data ? { kind: "document", data, contentType, url: currentUrl } : { kind: "response_too_large" };
        }

        if (response.ok && /(?:application\/(?:rss|atom)\+xml|text\/xml|application\/xml)/i.test(contentType)) {
          const data = await readLimitedBody(response, this.maxTextBytes, signal);
          if (!data) return { kind: "response_too_large" };
          const text = new TextDecoder().decode(data);
          if (looksLikeFeed(text)) {
            return { kind: "rss", url: currentUrl, text };
          }
          return null;
        }

        if (!response.ok || !contentType.includes("text/html")) {
          await cancelBodyQuietly(response);
          return null;
        }

        // Cap the decoded HTTP body before allocation/parsing. Over-limit
        // HTML must not be re-downloaded through the Chromium/reader fallback.
        const data = await readLimitedBody(response, this.maxHtmlBytes, signal);
        if (!data) return { kind: "response_too_large" };
        const buffer = Buffer.from(data);
        if (buffer.length < 500) {
          return null;
        }

        return {
          kind: "html",
          html: this.decodeHtmlBuffer(buffer),
          buffer,
        };
      }

      return null;
    } catch (error) {
      if (signal?.aborted) throw new InvocationError("cancelled");
      if (isGuardedFetchRejection(error)) return { kind: "blocked" };
      return null;
    }
  }

  private async fetchText(url: string, accept: string, signal?: AbortSignal): Promise<TextFetchResult> {
    let currentUrl = url;

    try {
      for (let redirectCount = 0; redirectCount <= ContentFetcher.MAX_HTTP_REDIRECTS; redirectCount += 1) {
        throwIfAborted(signal);
        if (!(await this.isFetchUrlAllowed(currentUrl))) {
          return { kind: "blocked" };
        }
        throwIfAborted(signal);

        const response = await guardedHttpFetch(currentUrl, {
          headers: {
            "User-Agent":
              "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36",
            Accept: accept,
          },
          signal: combineTimeoutSignal(10000, signal),
        });

        if (isRedirectStatus(response.status)) {
          const location = response.headers.get("location");
          // The redirect body is not used; release its stream before opening
          // the next guarded connection or falling back to another candidate.
          await cancelBodyQuietly(response);
          if (!location) return null;

          currentUrl = new URL(location, currentUrl).toString();
          continue;
        }

        if (!response.ok) {
          await cancelBodyQuietly(response);
          return null;
        }

        // Reject oversized fast-path text without retrying the same resource
        // through HTTP, Chromium or a reader service.
        const data = await readLimitedBody(response, this.maxTextBytes, signal);
        if (!data) return { kind: "response_too_large" };
        return {
          kind: "text",
          url: currentUrl,
          text: new TextDecoder().decode(data),
          contentType: response.headers.get("content-type") ?? "",
        };
      }
    } catch (error) {
      if (signal?.aborted) throw new InvocationError("cancelled");
      if (isGuardedFetchRejection(error)) return { kind: "blocked" };
      return null;
    }

    return null;
  }

  private async isFetchUrlAllowed(url: string): Promise<boolean> {
    return (await validatePublicHttpUrl(url)).ok;
  }

  private decodeHtmlBuffer(buffer: Buffer): string {
    let html = buffer.toString("utf-8");
    const head = buffer.subarray(0, 2048).toString("ascii");
    const charsetMatch = head.match(/<meta[^>]+charset=["']?\s*([a-zA-Z0-9-]+)/i);
    if (charsetMatch) {
      const detectedCharset = charsetMatch[1].toLowerCase();
      if (detectedCharset !== "utf-8" && !detectedCharset.includes("utf")) {
        html = iconv.decode(buffer, detectedCharset);
      }
    }
    return html;
  }

  private parseMarkdownToArticle(markdown: string, originalUrl: string, finalUrl: string): FetchArticle {
    const stripped = stripMarkdown(markdown);
    const title = extractMarkdownTitle(markdown) || extractTitleFromUrl(originalUrl);
    const content = this.truncateContent(stripped);

    return {
      url: finalUrl,
      title,
      content,
      fullText: `# ${title}\n\n${content}`,
    };
  }

  private parseRssToArticle(xml: string, originalUrl: string, finalUrl: string): FetchArticle | null {
    const items = extractFeedItems(xml);
    if (items.length === 0) return null;

    const title = extractFeedTitle(xml) || extractTitleFromUrl(originalUrl);
    const content = this.truncateContent(
      items
        .map((item, index) => {
          const parts = [`${index + 1}. ${item.title || item.url}`];
          if (item.url) parts.push(`   ${item.url}`);
          if (item.snippet) parts.push(`   ${item.snippet}`);
          return parts.join("\n");
        })
        .join("\n\n"),
    );

    return {
      url: finalUrl,
      title,
      content,
      fullText: `# ${title}\n\n${content}`,
    };
  }
}

function isEnabledEnvFlag(value: string | undefined): boolean {
  return parseEnvBool(value, false);
}

function isRedirectStatus(status: number): boolean {
  return status >= 300 && status < 400;
}

const GITHUB_RAW_BASE = "https://raw.githubusercontent.com";
const README_NAMES = ["README.md", "readme.md", "Readme.md"];

function toGitHubRawCandidates(url: string): string[] {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return [];
  }

  const hostname = parsed.hostname.toLowerCase();
  if (hostname === "raw.githubusercontent.com") {
    return [parsed.toString()];
  }

  if (hostname !== "github.com" && hostname !== "www.github.com") {
    return [];
  }

  const parts = parsed.pathname.split("/").filter(Boolean);
  if (parts.length < 2) return [];

  const owner = parts[0];
  const repo = parts[1];

  if (parts.length === 2) {
    return ["main", "master"].flatMap((branch) =>
      README_NAMES.map((name) => `${GITHUB_RAW_BASE}/${owner}/${repo}/${branch}/${name}`),
    );
  }

  if (parts[2] === "blob" && parts.length >= 5) {
    return [`${GITHUB_RAW_BASE}/${owner}/${repo}/${parts[3]}/${parts.slice(4).join("/")}`];
  }

  if (parts[2] === "tree" && parts.length >= 4) {
    const branch = parts[3];
    const path = parts.slice(4).join("/");
    const prefix = path ? `${path}/` : "";
    return README_NAMES.map((name) => `${GITHUB_RAW_BASE}/${owner}/${repo}/${branch}/${prefix}${name}`);
  }

  return [];
}

function safeHostname(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

function toRssCandidates(url: string): string[] {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return [];
  }

  const pathname = parsed.pathname.toLowerCase();
  // Only treat URLs that already look like feeds as RSS candidates; never
  // speculatively probe unrelated root paths on ordinary blog/news pages.
  const isFeedUrl =
    pathname.endsWith(".xml") ||
    pathname.endsWith(".rss") ||
    pathname.endsWith(".atom") ||
    pathname.includes("/feed") ||
    pathname.includes("/rss") ||
    pathname.includes("/atom");

  return isFeedUrl ? [parsed.toString()] : [];
}

function stripHtmlComments(text: string): string {
  let out = text;
  for (;;) {
    const start = out.indexOf("<!--");
    if (start === -1) break;
    const endStandard = out.indexOf("-->", start + 4);
    const endBang = out.indexOf("--!>", start + 4);
    let end = -1;
    let endLen = 0;
    if (endStandard !== -1 && (endBang === -1 || endStandard < endBang)) {
      end = endStandard;
      endLen = 3;
    } else if (endBang !== -1) {
      end = endBang;
      endLen = 4;
    }
    if (end === -1) {
      out = out.slice(0, start);
      break;
    }
    out = out.slice(0, start) + out.slice(end + endLen);
  }
  return out;
}

function stripMarkdown(text: string): string {
  return stripHtmlComments(text)
    .replace(/^---[\s\S]*?---\s*/m, "")
    .replace(/<details>[\s\S]*?<\/details>/gi, "")
    .replace(/<img\s+[^>]*alt=["']([^"']*)["'][^>]*\/?>/gi, "$1")
    .replace(/<img\s+[^>]*\/?>/gi, "")
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^>\s?/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function extractMarkdownTitle(text: string): string {
  const heading = text.match(/^#\s+(.+)$/m);
  if (heading) return heading[1].trim();

  const titleLine = text.match(/^title:\s*(.+)$/im);
  return titleLine ? titleLine[1].trim() : "";
}

function extractTitleFromUrl(url: string): string {
  try {
    const parsed = new URL(url);
    const parts = parsed.pathname.split("/").filter(Boolean);
    return parts.length > 0 ? parts[parts.length - 1].replace(/[-_]/g, " ") : parsed.hostname;
  } catch {
    return "Untitled Page";
  }
}

function looksLikeFeed(text: string): boolean {
  return text.includes("<rss") || text.includes("<feed") || text.includes("<channel");
}

const XML_ENTITIES: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
};

function stripXmlTags(text: string): string {
  let stripped = text.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
  let previous: string;
  do {
    previous = stripped;
    stripped = stripped.replace(/<[^<>]+>/g, " ");
  } while (stripped !== previous);
  return stripped
    .replace(/&(?:amp|lt|gt|quot|#39);/g, (entity) => XML_ENTITIES[entity] ?? entity)
    .replace(/\s+/g, " ")
    .trim();
}

function extractFeedTitle(xml: string): string {
  const match =
    xml.match(/<title[^>]*><!\[CDATA\[([\s\S]*?)\]\]><\/title>/i) || xml.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return match ? stripXmlTags(match[1]).slice(0, 120) : "";
}

function extractFeedItems(xml: string): Array<{ title: string; url: string; snippet: string }> {
  const blocks = xml.match(/<item[\s\S]*?<\/item>/gi) || xml.match(/<entry[\s\S]*?<\/entry>/gi) || [];

  return blocks
    .slice(0, 25)
    .map((block) => {
      const titleMatch =
        block.match(/<title[^>]*><!\[CDATA\[([\s\S]*?)\]\]><\/title>/i) ||
        block.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
      const linkMatch =
        block.match(/<link[^>]*href=["']([^"']+)["'][^>]*\/?>/i) || block.match(/<link>([^<]+)<\/link>/i);
      const descriptionMatch =
        block.match(/<description[^>]*><!\[CDATA\[([\s\S]*?)\]\]><\/description>/i) ||
        block.match(/<description[^>]*>([\s\S]*?)<\/description>/i) ||
        block.match(/<summary[^>]*>([\s\S]*?)<\/summary>/i);

      return {
        title: titleMatch ? stripXmlTags(titleMatch[1]).slice(0, 140) : "",
        url: linkMatch ? stripXmlTags(linkMatch[1]) : "",
        snippet: descriptionMatch ? stripXmlTags(descriptionMatch[1]).slice(0, 240) : "",
      };
    })
    .filter((item) => item.title || item.url);
}
