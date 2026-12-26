#!/usr/bin/env node
// Explicit, metadata-only diagnosis of the two HTML adapters under issue #266.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

async function main() {
  const { values } = parseArgs({
    options: {
      live: { type: "boolean", default: false },
      "max-requests": { type: "string" },
      providers: { type: "string", default: "duckduckgo,bing" },
      json: { type: "string" },
    },
  });
  const providers = values.providers.split(",");
  const maxRequests = Number(values["max-requests"]);
  assert(values.live && Number.isSafeInteger(maxRequests) && maxRequests >= providers.length && maxRequests <= 4);
  assert(new Set(providers).size === providers.length && providers.every((p) => ["duckduckgo", "bing"].includes(p)));
  assert(!values.json || !existsSync(values.json));
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const corpus = readFileSync(join(root, "evals/providers/baseline-v1.jsonl"), "utf8");
  const { query } = JSON.parse(corpus.split("\n")[0]);
  const load = (file) => import(pathToFileURL(join(root, "build", file)).href);
  const { JSDOM } = await import("jsdom");
  const { fetchProvider, readCapped, BROWSER_USER_AGENT } = await load("providers/shared.js");
  const { withProviderRequestBudget } = await load("providers/request-budget.js");
  const { closeGuardedHttpAgents } = await load("security/guarded-fetch.js");
  const { assertHtmlSearchOutcome } = await load("providers/html-outcome.js");
  const { parseDuckDuckGoResults, parseBingResults } = await load("search-utils.js");
  const targets = {
    duckduckgo: {
      url: `https://lite.duckduckgo.com/lite/?q=${encodeURIComponent(query)}`,
      parser: parseDuckDuckGoResults,
    },
    bing: { url: `https://www.bing.com/search?q=${encodeURIComponent(query)}&mkt=en-US`, parser: parseBingResults },
  };
  const selectors = [
    "a.result-link",
    ".b_algo",
    "#b_results",
    "#b_results .b_no",
    "form#challenge-form",
    'form[action*="/anomaly.js"]',
    "#b_captcha",
    'form[action*="/turing/captcha"]',
    ".cf-turnstile",
  ];
  let measured;
  try {
    measured = await withProviderRequestBudget(maxRequests, async () => {
      const rows = [];
      for (const provider of providers) {
        if (rows.length) await new Promise((resolve) => setTimeout(resolve, 1500));
        const startedAt = new Date().toISOString();
        const response = await fetchProvider(targets[provider].url, {
          headers: {
            "User-Agent": BROWSER_USER_AGENT,
            Accept:
              provider === "duckduckgo"
                ? "text/html"
                : "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "Accept-Language": "en-US,en;q=0.9",
          },
          signal: AbortSignal.timeout(15000),
        });
        const html = await readCapped(response);
        const resultCount = targets[provider].parser(html).length;
        let classification = response.ok ? (resultCount ? "results" : "empty") : "http-error";
        if (response.ok)
          try {
            assertHtmlSearchOutcome(provider, html, resultCount);
          } catch (error) {
            classification = error.message.endsWith("a challenge page") ? "challenge" : "unrecognized-response";
          }
        const dom = new JSDOM(html);
        try {
          rows.push({
            provider,
            queryId: "q001",
            startedAt,
            finishedAt: new Date().toISOString(),
            httpStatus: response.status,
            htmlContentType: /^(text\/html|application\/xhtml\+xml)(;|$)/i.test(
              response.headers.get("content-type") ?? "",
            ),
            bytes: Buffer.byteLength(html),
            responseSha256: createHash("sha256").update(html).digest("hex"),
            resultCount,
            classification,
            structure: Object.fromEntries(
              selectors.map((selector) => [selector, dom.window.document.querySelectorAll(selector).length]),
            ),
          });
        } finally {
          dom.window.close();
        }
      }
      return rows;
    });
  } finally {
    await closeGuardedHttpAgents();
  }
  const receipt = {
    evidenceVersion: 1,
    recordedAt: new Date().toISOString(),
    node: process.version,
    platform: process.platform,
    corpusSha256: createHash("sha256").update(corpus).digest("hex"),
    maxRequests,
    ...measured,
    implementation: Object.fromEntries(
      [
        "scripts/diagnose-provider-pages.mjs",
        "build/providers/html-outcome.js",
        "build/providers/duckduckgo.js",
        "build/providers/bing.js",
      ].map((file) => [
        file,
        createHash("sha256")
          .update(readFileSync(join(root, file)))
          .digest("hex"),
      ]),
    ),
    scope:
      "One fixed public query per provider, metadata only; no raw pages, result text/URLs, response tokens, request credentials, paid APIs or challenge bypass",
  };
  if (values.json) writeFileSync(values.json, `${JSON.stringify(receipt, null, 2)}\n`, { flag: "wx" });
  process.stdout.write(`${JSON.stringify(receipt)}\n`);
}

try {
  await main();
} catch {
  process.stderr.write(
    "Provider page diagnostics refused or failed. Use explicit --live, --max-requests 1..4, duckduckgo/bing and a new output path.\n",
  );
  process.exitCode = 1;
}
