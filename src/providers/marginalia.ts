import { JSDOM } from "jsdom";
import { parseMarginaliaResults, type SearchLocale } from "../search-utils.js";
import type { SearchResultItem } from "../cache/types.js";
import { InvocationError, throwIfAborted } from "../runtime/request-context.js";
import { fetchSearchHtml } from "./shared.js";
import { measureProviderPhase, measureProviderPhaseSync } from "../runtime/provider-timing.js";
import { ProviderChallengeError } from "./base.js";

const MARGINALIA_ORIGIN = "https://marginalia-search.com";
const MAX_WAIT_MS = 5_000;
const TOTAL_BUDGET_MS = 2_500;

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
  return fetchSearchHtml("marginalia", url, locale, { signal });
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
  const callerSignal = isSignal ? optionsOrSignal : optionsOrSignal.signal;
  throwIfAborted(callerSignal);
  const controller = new AbortController();
  const signal = callerSignal ? AbortSignal.any([callerSignal, controller.signal]) : controller.signal;
  const startedAt = performance.now();
  const budgetError = () => new Error(`marginalia exceeded ${TOTAL_BUDGET_MS} ms budget`);
  const timer = setTimeout(() => controller.abort(budgetError()), TOTAL_BUDGET_MS);
  const sleep = isSignal
    ? (ms: number) => abortableSleep(ms, signal)
    : (optionsOrSignal.sleep ?? ((ms: number) => abortableSleep(ms, signal)));
  try {
    let html = await fetchPage(
      `https://marginalia-search.com/search?query=${encodeURIComponent(query)}`,
      locale,
      signal,
    );

    const wait = readWaitPage(html);
    if (wait) {
      // Respect the upstream delay; abandon this attempt instead of fetching early.
      if (wait.waitMs >= TOTAL_BUDGET_MS - (performance.now() - startedAt)) throw budgetError();
      await measureProviderPhase("waitMs", () => sleep(wait.waitMs));
      throwIfAborted(signal);
      html = await fetchPage(wait.continueUrl, locale, signal);
      if (readWaitPage(html)) {
        const challenge = new ProviderChallengeError("marginalia");
        challenge.message = "marginalia served a bot-check page";
        throw challenge;
      }
    }

    throwIfAborted(signal);
    const results = measureProviderPhaseSync("parseMs", () =>
      parseMarginaliaResults(html, (doc, count) => {
        if (count > 0) return;
        doc.querySelectorAll("script,style,noscript").forEach((element) => {
          element.remove();
        });
        const main = doc.querySelector("main");
        const heading = main?.querySelector("h1.sr-only")?.textContent?.trim();
        const message = main?.textContent?.replace(/\s+/g, " ").trim() ?? "";
        // Observed clean-empty UI, not an arbitrary page with zero parsed anchors.
        if (
          heading === "Results" &&
          /^No search results found\.\s+Try different search terms, or spelling variations\./.test(message)
        )
          return;
        throw new Error("marginalia returned an unrecognized response with no parsed results");
      }),
    );
    if (performance.now() - startedAt >= TOTAL_BUDGET_MS) throw budgetError();
    return results;
  } catch (error) {
    throwIfAborted(callerSignal);
    if (controller.signal.aborted) throw budgetError();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
