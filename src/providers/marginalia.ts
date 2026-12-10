import { JSDOM } from "jsdom";
import { parseMarginaliaResults, type SearchLocale } from "../search-utils.js";
import type { SearchResultItem } from "../cache/types.js";
import { InvocationError, throwIfAborted } from "../runtime/request-context.js";
import { BROWSER_USER_AGENT, combineTimeoutSignal, fetchProvider, readCapped } from "./shared.js";

const MARGINALIA_ORIGIN = "https://marginalia-search.com";
const MAX_WAIT_MS = 5_000;

type WaitPage = { continueUrl: string; waitMs: number };

/**
 * Under load Marginalia answers with a "Wait A Moment" page that asks the client to
 * wait a second and then follow a one-time link (offered in <noscript> for clients
 * without JavaScript). Returns that link and the requested wait, or null.
 */
function readWaitPage(html: string): WaitPage | null {
  if (!html.includes("Wait A Moment")) return null;
  const dom = new JSDOM(html, { url: MARGINALIA_ORIGIN });
  try {
    const doc = dom.window.document;
    // jsdom parses <noscript> as markup because it runs without scripting.
    const href = doc.querySelector("main noscript a[href]")?.getAttribute("href");
    if (!href) return null;
    const resolved = new URL(href, MARGINALIA_ORIGIN);
    if (resolved.origin !== MARGINALIA_ORIGIN) {
      throw new Error(`marginalia wait page pointed to unexpected origin: ${resolved.origin}`);
    }
    const seconds = Number(doc.querySelector("#countdown")?.getAttribute("data-tr") ?? "1");
    const waitMs = Math.min(MAX_WAIT_MS, (Number.isFinite(seconds) && seconds > 0 ? seconds : 1) * 1000);
    return { continueUrl: resolved.toString(), waitMs };
  } finally {
    dom.window.close();
  }
}

async function fetchPage(url: string, locale: SearchLocale, signal?: AbortSignal): Promise<string> {
  const response = await fetchProvider(url, {
    headers: {
      "User-Agent": BROWSER_USER_AGENT,
      Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "Accept-Language": locale.acceptLanguage,
    },
    signal: combineTimeoutSignal(10_000, signal),
  });

  if (!response.ok) {
    throw new Error(`marginalia returned HTTP ${response.status}`);
  }
  return readCapped(response);
}

function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  throwIfAborted(signal);
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new InvocationError("cancelled"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Marginalia: an independent index that favours non-commercial, text-heavy sites. */
export async function searchMarginalia(
  query: string,
  locale: SearchLocale,
  optionsOrSignal: AbortSignal | { sleep?: (ms: number) => Promise<void>; signal?: AbortSignal } = {},
): Promise<SearchResultItem[]> {
  const isSignal = optionsOrSignal instanceof AbortSignal;
  const signal = isSignal ? optionsOrSignal : optionsOrSignal.signal;
  const sleep = isSignal
    ? (ms: number) => abortableSleep(ms, signal)
    : (optionsOrSignal.sleep ?? ((ms: number) => abortableSleep(ms, signal)));
  let html = await fetchPage(`https://marginalia-search.com/search?query=${encodeURIComponent(query)}`, locale, signal);

  const wait = readWaitPage(html);
  if (wait) {
    await sleep(wait.waitMs);
    throwIfAborted(signal);
    html = await fetchPage(wait.continueUrl, locale, signal);
    if (readWaitPage(html)) throw new Error("marginalia served a bot-check page");
  }

  return parseMarginaliaResults(html);
}
