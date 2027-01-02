import { parseRecoveryDocument, parseMarginaliaResults, type SearchLocale } from "../search-utils.js";
import type { SearchResultItem } from "../cache/types.js";
import { InvocationError, throwIfAborted } from "../runtime/request-context.js";
import { fetchSearchHtml } from "./shared.js";
import { measureProviderPhase, measureProviderPhaseSync } from "../runtime/provider-timing.js";
import {
  BING_FALLBACK_RESERVE_MS,
  fallbackFetchMs,
  ProviderChallengeError,
  ProviderTrialTimeoutError,
  ProviderWaitDeferred,
} from "./base.js";

export const MARGINALIA_ORIGIN = "https://marginalia-search.com";
const MAX_WAIT_MS = 5_000;
const TOTAL_BUDGET_MS = 2_500;
// Retain the owned-budget reserve, and also avoid paying a full second of
// upstream wait before trying an eligible configured peer in fallback mode.
const CONTINUATION_RESERVE_MS = 1_000;
const MIN_HANDOFF_WAIT_MS = 1_000;

type WaitPage = { continueUrl: string; waitMs: number };

/**
 * Under load Marginalia answers with a "Wait A Moment" page that asks the client to
 * wait a second and then follow a one-time link (offered in <noscript> for clients
 * without JavaScript). Returns that link and the requested wait, or null.
 */
function readWaitPage(html: string): WaitPage | null {
  if (!html.includes("Wait A Moment")) return null;
  const doc = parseRecoveryDocument(html, MARGINALIA_ORIGIN);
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

const budgetError = () => new Error(`marginalia exceeded ${TOTAL_BUDGET_MS} ms budget`);

async function withinBudget<T>(
  callerSignal: AbortSignal | undefined,
  budgetMs: number,
  operation: (signal: AbortSignal) => Promise<T>,
  expired: () => Error = budgetError,
): Promise<T> {
  throwIfAborted(callerSignal);
  if (budgetMs <= 0) throw expired();
  const controller = new AbortController();
  const signal = callerSignal ? AbortSignal.any([callerSignal, controller.signal]) : controller.signal;
  const startedAt = performance.now();
  const timer = setTimeout(() => controller.abort(expired()), budgetMs);
  try {
    const result = await operation(signal);
    throwIfAborted(callerSignal);
    if (performance.now() - startedAt >= budgetMs) throw expired();
    return result;
  } catch (error) {
    throwIfAborted(callerSignal);
    if (controller.signal.aborted) throw controller.signal.reason;
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function readResults(html: string): SearchResultItem[] {
  return measureProviderPhaseSync("parseMs", () =>
    parseMarginaliaResults(html, (doc, count) => {
      if (count > 0) return;
      doc.querySelectorAll("script,style,noscript").forEach((element) => {
        element.remove();
      });
      const main = doc.querySelector("main");
      const heading = main?.querySelector("h1.sr-only")?.textContent?.trim();
      const message = main?.textContent?.replace(/\s+/g, " ").trim() ?? "";
      if (
        heading === "Results" &&
        /^No search results found\.\s+Try different search terms, or spelling variations\./.test(message)
      )
        return;
      throw new Error("marginalia returned an unrecognized response with no parsed results");
    }),
  );
}

async function continueWait(
  wait: WaitPage,
  remainingWaitMs: number,
  locale: SearchLocale,
  signal: AbortSignal,
  sleep?: (ms: number) => Promise<void>,
): Promise<SearchResultItem[]> {
  if (remainingWaitMs > 0)
    await measureProviderPhase("waitMs", () =>
      sleep ? sleep(Math.ceil(remainingWaitMs)) : abortableSleep(Math.ceil(remainingWaitMs), signal),
    );
  throwIfAborted(signal);
  const html = await fetchPage(wait.continueUrl, locale, signal);
  if (readWaitPage(html)) {
    const challenge = new ProviderChallengeError("marginalia");
    challenge.message = "marginalia served a bot-check page";
    throw challenge;
  }
  throwIfAborted(signal);
  return readResults(html);
}

/** Marginalia: an independent index that favours non-commercial, text-heavy sites. */
export async function searchMarginalia(
  query: string,
  locale: SearchLocale,
  optionsOrSignal:
    | AbortSignal
    | {
        sleep?: (ms: number) => Promise<void>;
        signal?: AbortSignal;
        deferWait?: boolean;
        fallbackDeadline?: number | undefined;
      } = {},
): Promise<SearchResultItem[]> {
  const options = optionsOrSignal instanceof AbortSignal ? { signal: optionsOrSignal } : optionsOrSignal;
  const callerSignal = options.signal;
  const startedAt = performance.now();
  return withinBudget(callerSignal, TOTAL_BUDGET_MS, async (signal) => {
    const url = `https://marginalia-search.com/search?query=${encodeURIComponent(query)}`;
    const trial = options.fallbackDeadline !== undefined;
    const html = trial
      ? await withinBudget(
          signal,
          fallbackFetchMs(options.fallbackDeadline, "marginaliaTrial"),
          (trialSignal) => fetchPage(url, locale, trialSignal),
          () => new ProviderTrialTimeoutError("marginalia first-page trial timed out"),
        )
      : await fetchPage(url, locale, signal);

    const wait = readWaitPage(html);
    if (wait) {
      // Respect the upstream delay; abandon this attempt instead of fetching early.
      const detectedAt = performance.now();
      const remainingBudget = TOTAL_BUDGET_MS - (detectedAt - startedAt);
      if (wait.waitMs >= remainingBudget) throw budgetError();
      // Only a spaced trial can spend a full second waiting before Bing. Leave room
      // for the entire remaining Marginalia budget, even if its continuation stalls.
      const handOff =
        options.fallbackDeadline === undefined
          ? wait.waitMs >= MIN_HANDOFF_WAIT_MS
          : wait.waitMs > MIN_HANDOFF_WAIT_MS ||
            options.fallbackDeadline - detectedAt < remainingBudget + BING_FALLBACK_RESERVE_MS;
      if (options.deferWait && (handOff || remainingBudget - wait.waitMs < CONTINUATION_RESERVE_MS)) {
        throw new ProviderWaitDeferred(wait.waitMs, async (resumeSignal) => {
          const caller =
            callerSignal && resumeSignal
              ? AbortSignal.any([callerSignal, resumeSignal])
              : (callerSignal ?? resumeSignal);
          const elapsed = Math.max(0, performance.now() - detectedAt);
          // Charge all requested upstream wait, including time overlapped by the peer.
          // Only peer time beyond that wait is excluded; never grant a fresh 2.5-second budget.
          const budget = remainingBudget - Math.min(wait.waitMs, elapsed);
          return withinBudget(caller, budget, (resumedSignal) =>
            continueWait(wait, Math.max(0, wait.waitMs - elapsed), locale, resumedSignal, options.sleep),
          );
        });
      }
      return continueWait(wait, wait.waitMs, locale, signal, options.sleep);
    }

    throwIfAborted(signal);
    return readResults(html);
  });
}
