import assert from "node:assert/strict";

const required = { tavily: "TAVILY_API_KEY", exa: "EXA_API_KEY", webz: "WEBZ_API_TOKEN", searxng: "SEARXNG_BASE_URL" };
const known = new Set([
  "duckduckgo",
  "bing",
  "brave",
  "google",
  "searxng",
  "yahoo",
  "marginalia",
  "tavily",
  "exa",
  "webz",
]);

export function validateLiveBudget({
  live,
  maxRequests,
  concurrency,
  delayMs,
  providers,
  env,
  spendCapUsd,
  paidRequestUsd,
}) {
  assert(live === true, "Explicit --live is required");
  assert(Number.isSafeInteger(maxRequests) && maxRequests > 0 && maxRequests <= 100, "--max-requests must be 1..100");
  assert(concurrency === 1, "Only --concurrency 1 is supported");
  assert(Number.isSafeInteger(delayMs) && delayMs >= 1000 && delayMs <= 60000, "--delay must be 1000..60000 ms");
  assert(
    providers.length && new Set(providers).size === providers.length && providers.every((name) => known.has(name)),
    "Unknown or duplicate provider selection",
  );
  for (const name of providers)
    if (required[name]) assert(env[required[name]]?.trim(), "Explicit provider configuration is required");
  const paid = providers.some(
    (name) => ["tavily", "exa", "webz"].includes(name) || (name === "brave" && env.BRAVE_SEARCH_API_KEY?.trim()),
  );
  if (paid) {
    assert(
      Number.isFinite(paidRequestUsd) && paidRequestUsd > 0 && Number.isFinite(spendCapUsd) && spendCapUsd > 0,
      "Paid providers require an approved --spend-cap-usd and conservative --paid-request-usd ceiling",
    );
    assert(maxRequests * paidRequestUsd <= spendCapUsd, "Worst-case request cost exceeds approved cap");
  }
  return { paidUpperBoundUsd: paid ? maxRequests * paidRequestUsd : 0, paid };
}
