import { combineTimeoutSignal, throwIfAborted } from "../runtime/request-context.js";
import { guardedHttpFetch } from "../security/guarded-fetch.js";
import { PEER_VALIDATION_MS } from "./base.js";
import { budgetProviderRequest } from "./request-budget.js";
import { beginProviderPhase, recordProviderTransport } from "../runtime/provider-timing.js";
import { parseRetryAfterMs, ProviderRateLimitError } from "../security/politeness.js";

export { combineTimeoutSignal };

export const BROWSER_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36";

export function stripTags(text: string): string {
  let previous: string;
  let current = text;
  do {
    previous = current;
    current = current.replace(/<[^<>]*>/g, "");
  } while (current !== previous);
  return current.replace(/[<>]/g, "").trim();
}

const MAX_PROVIDER_REDIRECTS = 3;
const DEFAULT_PROVIDER_MAX_BYTES = 2 * 1024 * 1024;

export type ProviderFetchOptions = {
  /**
   * Explicit operator opt-out for self-hosted internal services (SearXNG).
   * Never set for fixed-host public providers.
   */
  allowPrivate?: boolean;
  /** Short positive precheck reuse; new sockets always retain DNS peer checks. */
  reuseValidation?: boolean;
  /** Fail closed on a stalled precheck; never bypass socket address checks. */
  validationTimeoutMs?: number;
  /** Bounded non-sliding reuse horizon; socket-time DNS checks remain fresh. */
  validationReuseMs?: number;
};

function isRedirectStatus(status: number): boolean {
  return status >= 300 && status < 400;
}

/** Discarded streams must not wait for GC or let a stalled cleanup hide the original outcome. */
function discardResponse(response: Response): void {
  try {
    void response.body?.cancel().catch(() => {
      /* Cancellation is best effort; preserve the original HTTP/redirect/cancellation outcome. */
    });
  } catch {
    /* A locked/errored stream cannot replace the provider failure with a cleanup error. */
  }
}

/**
 * Guarded transport for provider requests: outbound URL/DNS policy at socket
 * time, manual redirects revalidated as same-origin (no protocol downgrade),
 * and a hard hop limit. Raw global fetch follows up to 20 redirects — including
 * cross-origin and https→http — with no outbound policy at all.
 */
export async function fetchProvider(
  url: string,
  init: RequestInit = {},
  options: ProviderFetchOptions = {},
): Promise<Response> {
  const doFetch = options.allowPrivate
    ? (target: string) => fetch(target, { ...init, redirect: "manual" })
    : (target: string) =>
        guardedHttpFetch(target, init, {
          reuseValidation: options.reuseValidation ?? false,
          ...(options.validationTimeoutMs === undefined ? {} : { validationTimeoutMs: options.validationTimeoutMs }),
          ...(options.validationReuseMs === undefined ? {} : { validationReuseMs: options.validationReuseMs }),
        });

  let current = url;
  throwIfAborted(init.signal ?? undefined);
  const dispatch = () => {
    recordProviderTransport();
    return doFetch(current);
  };
  let response = await budgetProviderRequest(dispatch);
  let ownsResponse = true;
  try {
    for (let hop = 0; hop < MAX_PROVIDER_REDIRECTS && isRedirectStatus(response.status); hop += 1) {
      throwIfAborted(init.signal ?? undefined);
      const location = response.headers.get("location");
      if (!location) throw new Error("provider redirect without a location header");
      const next = new URL(location, current);
      const base = new URL(current);
      const insecureDowngrade = next.protocol === "http:" && !options.allowPrivate;
      if (next.origin !== base.origin || insecureDowngrade) {
        throw new Error(`provider redirect blocked: ${next.origin} is cross-origin or insecure`);
      }
      discardResponse(response);
      ownsResponse = false;
      current = next.toString();
      response = await budgetProviderRequest(dispatch);
      ownsResponse = true;
    }
    if (isRedirectStatus(response.status)) throw new Error("provider redirect limit exceeded");
    throwIfAborted(init.signal ?? undefined);
    ownsResponse = false;
    return response;
  } finally {
    if (ownsResponse) discardResponse(response);
  }
}

/**
 * Reads at most maxBytes of a provider response body and aborts fail-closed on
 * overflow, so a hostile or compromised endpoint cannot buffer unbounded heap.
 */
export async function readCapped(response: Response, maxBytes = DEFAULT_PROVIDER_MAX_BYTES): Promise<string> {
  const finish = beginProviderPhase("bodyMs");
  try {
    const body = response.body;
    if (!body) return "";
    const reader = body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        total += value.byteLength;
        if (total > maxBytes) throw new Error(`provider response too large (over ${maxBytes} bytes)`);
        chunks.push(value);
      }
    } finally {
      // Release the connection on overflow/error; a no-op after a clean read.
      await reader.cancel().catch(() => {
        /* ignore stream cancel errors after clean read or abort */
      });
    }
    return Buffer.concat(chunks).toString("utf8");
  } finally {
    finish();
  }
}

const DEFAULT_HTML_ACCEPT = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";

/**
 * Fetches a search provider's HTML results page with shared browser headers,
 * timeout composition, status error surfacing, and capped body reading.
 */
export async function fetchSearchHtml(
  provider: string,
  url: string,
  locale: { acceptLanguage: string },
  options: {
    timeoutMs?: number;
    accept?: string;
    signal?: AbortSignal | undefined;
    onResponseMetadata?: (metadata: { retryAfterPresent: boolean }) => void;
  } = {},
): Promise<string> {
  const response = await fetchProvider(
    url,
    {
      headers: {
        "User-Agent": BROWSER_USER_AGENT,
        Accept: options.accept ?? DEFAULT_HTML_ACCEPT,
        "Accept-Language": locale.acceptLanguage,
      },
      signal: combineTimeoutSignal(options.timeoutMs ?? 10_000, options.signal),
    },
    {
      reuseValidation: true,
      ...(provider === "bing" ? { validationReuseMs: 30_000 } : {}),
      ...(provider === "duckduckgo" || provider === "marginalia" ? { validationTimeoutMs: PEER_VALIDATION_MS } : {}),
    },
  );
  if (!response.ok) {
    // A block (403/429) or outage must surface as an error, not as "no results".
    discardResponse(response);
    const message = `${provider} returned HTTP ${response.status}`;
    const retryAfterMs = parseRetryAfterMs(response.headers.get("retry-after"));
    if ((response.status === 429 || response.status === 503) && retryAfterMs !== null)
      throw new ProviderRateLimitError(message, retryAfterMs);
    throw new Error(message);
  }
  const html = await readCapped(response);
  // Notify only after consuming/cancelling the body, so observer failure cannot
  // strand a connection. Never expose header/cookie values to timing observers.
  options.onResponseMetadata?.({ retryAfterPresent: response.headers.has("retry-after") });
  return html;
}
