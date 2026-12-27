import { JSDOM } from "jsdom";
import { ProviderChallengeError } from "./base.js";

/** Validate adapter outcomes using page structure, never query/title keywords. */
export function assertHtmlSearchOutcome(provider: "duckduckgo" | "bing", html: string, resultCount: number): void {
  const dom = new JSDOM(html);
  try {
    assertSearchDocumentOutcome(provider, dom.window.document, resultCount);
  } finally {
    dom.window.close();
  }
}

/** Validate the existing parser document before its owner closes it. */
export function assertSearchDocumentOutcome(provider: "duckduckgo" | "bing", doc: Document, resultCount: number): void {
  const challenge =
    provider === "duckduckgo"
      ? doc.querySelector('form#challenge-form, form[action*="/anomaly.js"]')
      : doc.querySelector('form[action*="/turing/captcha"]');
  if (challenge) throw new ProviderChallengeError(provider);
  if (resultCount > 0) return;

  // An explicit provider no-result region is different from an unknown layout.
  // Ignore scripts so a generic challenge asset cannot invalidate a no-result page.
  for (const node of doc.querySelectorAll("script, style")) node.remove();
  const normalize = (value: string | null | undefined) => (value ?? "").replace(/\s+/g, " ").trim();
  const region = doc.querySelector(provider === "duckduckgo" ? ".no-results" : "#b_results .b_no");
  const explicitEmpty =
    region && /\b(?:no results|did not match any)\b|sonuç bulunamadı|sonuç yok/i.test(normalize(region.textContent));
  const minimalEmpty = /^no results[.!]?$/i.test(normalize(doc.body?.textContent));
  if (!explicitEmpty && !minimalEmpty) throw new Error(`${provider} returned an unrecognized response`);
}
