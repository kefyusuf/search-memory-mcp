// Fixed q005/q007 investigation: metadata only, no challenge solving or state export.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { JSDOM } from "jsdom";
import { fetchProvider, readCapped, BROWSER_USER_AGENT } from "../build/providers/shared.js";
import { withProviderRequestBudget } from "../build/providers/request-budget.js";
import { closeGuardedHttpAgents } from "../build/security/guarded-fetch.js";
import { parseBingResults, parseMarginaliaResults } from "../build/search-utils.js";
import { assertSearchDocumentOutcome } from "../build/providers/html-outcome.js";

const { values } = parseArgs({
  options: { live: { type: "boolean", default: false }, "max-requests": { type: "string" }, json: { type: "string" } },
});
assert(values.live && values["max-requests"] === "12" && values.json && !existsSync(values.json));
const corpus = readFileSync(new URL("../evals/providers/wider-repeat-v1.jsonl", import.meta.url), "utf8")
  .trim()
  .split("\n")
  .map(JSON.parse);
const cases = [5, 7].map((n) => ({ id: `q${String(n).padStart(3, "0")}`, query: corpus[n - 1].query }));
const rows = [];
const blocked = new Set();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let last = 0;
const origin = "https://marginalia-search.com";
async function page(provider, id, query, url, phase, signal) {
  if (last) await sleep(Math.max(0, 1500 - (performance.now() - last)));
  signal.throwIfAborted();
  last = performance.now();
  const response = await fetchProvider(
    url,
    {
      headers: {
        "User-Agent": BROWSER_USER_AGENT,
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
      },
      signal,
    },
    { reuseValidation: true },
  );
  const html = await readCapped(response);
  const dom = new JSDOM(html, { url: provider === "bing" ? "https://www.bing.com" : origin });
  try {
    const doc = dom.window.document;
    const selectorList =
      provider === "bing"
        ? [
            ".b_algo",
            ".b_algo h2 a[href]",
            "#b_results h2 a[href]",
            "#b_results .b_no",
            'form[action*="/turing/captcha"]',
          ]
        : ["main h2 a[href]", "main noscript a[href]", "#countdown"];
    const structure = Object.fromEntries(selectorList.map((s) => [s, doc.querySelectorAll(s).length]));
    const count = (provider === "bing" ? parseBingResults(html) : parseMarginaliaResults(html)).length;
    let classification = response.ok ? (count ? "results" : "empty") : "http-error";
    if (provider === "bing" && response.ok) {
      try {
        assertSearchDocumentOutcome("bing", doc, count);
      } catch (e) {
        classification = e.name === "ProviderChallengeError" ? "challenge" : "unrecognized";
      }
    }
    let wait = null;
    if (provider === "marginalia" && html.includes("Wait A Moment")) {
      const href = doc.querySelector("main noscript a[href]")?.getAttribute("href");
      if (href) {
        const target = new URL(href, origin);
        assert(target.origin === origin);
        const seconds = Number(doc.querySelector("#countdown")?.getAttribute("data-tr") ?? "1");
        wait = {
          url: target.toString(),
          ms: Math.min(5000, (Number.isFinite(seconds) && seconds > 0 ? seconds : 1) * 1000),
        };
        classification = "wait";
      } else classification = "unrecognized";
    }
    if (provider === "marginalia" && phase === "continuation" && wait) classification = "challenge";
    if (provider === "marginalia" && response.ok && !wait && count === 0) {
      const heading = doc.querySelector("main h1.sr-only")?.textContent?.trim();
      for (const n of doc.querySelectorAll("script,style,noscript")) n.remove();
      const text = doc.querySelector("main")?.textContent?.replace(/\s+/g, " ").trim() ?? "";
      if (
        heading !== "Results" ||
        !/^No search results found\.\s+Try different search terms, or spelling variations\./.test(text)
      )
        classification = "unrecognized";
    }
    const retryAfter = response.headers.has("retry-after");
    rows.push({
      provider,
      queryId: id,
      phase,
      httpStatus: response.status,
      bytes: Buffer.byteLength(html),
      responseSha256: createHash("sha256").update(html).digest("hex"),
      htmlContentType: /^(text\/html|application\/xhtml\+xml)(;|$)/i.test(response.headers.get("content-type") ?? ""),
      resultCount: count,
      classification,
      structure,
      setCookieCount: response.headers.getSetCookie().length,
      retryAfterPresent: retryAfter,
      queryInputMatches:
        provider === "bing" ? doc.querySelector('input[name="q"]')?.getAttribute("value") === query : null,
      requestedWaitMs: wait?.ms ?? null,
      continuationQueryMatches: wait ? new URL(wait.url).searchParams.get("query") === query : null,
    });
    if (
      ["challenge", "unrecognized", "http-error"].includes(classification) ||
      [403, 429].includes(response.status) ||
      retryAfter
    )
      blocked.add(provider);
    return wait;
  } finally {
    dom.window.close();
  }
}
let measured;
try {
  measured = await withProviderRequestBudget(12, async () => {
    for (let round = 1; round <= 2; round++)
      for (const c of cases) {
        if (blocked.has("bing")) {
          rows.push({
            provider: "bing",
            queryId: c.id,
            phase: `round-${round}`,
            classification: "skipped-after-block",
          });
          continue;
        }
        try {
          await page(
            "bing",
            c.id,
            c.query,
            `https://www.bing.com/search?${(round === 1) === (c.id === "q005") ? `q=${encodeURIComponent(c.query)}` : new URLSearchParams({ q: c.query }).toString()}`,
            (round === 1) === (c.id === "q005") ? "encoded" : "form",
            AbortSignal.timeout(15000),
          );
        } catch {
          blocked.add("bing");
          rows.push({
            provider: "bing",
            queryId: c.id,
            phase: `round-${round}`,
            classification: "transport-or-budget-error",
          });
        }
      }
    for (const c of cases) {
      if (blocked.has("marginalia")) {
        rows.push({ provider: "marginalia", queryId: c.id, classification: "skipped-after-block" });
        continue;
      }
      try {
        // Pacing precedes the provider-owned deadline, matching logical-start semantics.
        if (last) await sleep(Math.max(0, 1500 - (performance.now() - last)));
        const signal = AbortSignal.timeout(2500);
        const start = performance.now();
        const wait = await page(
          "marginalia",
          c.id,
          c.query,
          `${origin}/search?query=${encodeURIComponent(c.query)}`,
          "initial",
          signal,
        );
        if (wait && !blocked.has("marginalia")) {
          if (wait.ms >= 2500 - (performance.now() - start)) {
            rows.push({ provider: "marginalia", queryId: c.id, classification: "wait-exceeds-owned-budget" });
            continue;
          }
          await sleep(wait.ms);
          signal.throwIfAborted();
          await page("marginalia", c.id, c.query, wait.url, "continuation", signal);
        }
      } catch {
        blocked.add("marginalia");
        rows.push({ provider: "marginalia", queryId: c.id, classification: "transport-or-budget-error" });
      }
    }
    return rows;
  });
} finally {
  await closeGuardedHttpAgents();
}
const receipt = {
  issue: 306,
  mode: "fixed-exhaustion-structure",
  recordedAt: new Date().toISOString(),
  maxRequests: 12,
  corpusSha256: createHash("sha256")
    .update(readFileSync(new URL("../evals/providers/wider-repeat-v1.jsonl", import.meta.url)))
    .digest("hex"),
  ...measured,
  scope:
    "Fixed queries/locales, unchanged identity and guarded transport; metadata only. Stops provider diagnostics after block/retry-after. No raw pages, query/result/cookie/header/continuation values, paid APIs or challenge bypass.",
};
writeFileSync(values.json, JSON.stringify(receipt, null, 2) + "\n", { flag: "wx" });
console.log(JSON.stringify({ rows: rows.length, network: measured.network }));
