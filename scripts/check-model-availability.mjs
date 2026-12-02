#!/usr/bin/env node
/**
 * CI/release gate: every runtime model ID must be anonymously downloadable.
 *
 * The Xenova/Helsinki-NLP pt OPUS-MT set was withdrawn/gated (HTTP 401) and
 * silently broke Portuguese translation on fresh installs (issue #196). This
 * probe fails the build when any registered model becomes unavailable, so a
 * withdrawn upstream repo is caught here instead of at a user's first query.
 *
 * Run against the build output: npm run build && npm run check:models
 */
import { OPUS_MT_REGISTRY, LANG_DETECT_MODEL } from "../build/cache/crosslingual.js";
import { DEFAULT_EMBEDDING_MODEL } from "../build/cache/embedding.js";
import { DEFAULT_INTENT_MODEL } from "../build/search/intent.js";
import { DEFAULT_RERANK_MODEL } from "../build/search/rerank.js";

const models = [
  ...Object.values(OPUS_MT_REGISTRY),
  LANG_DETECT_MODEL,
  DEFAULT_EMBEDDING_MODEL,
  DEFAULT_INTENT_MODEL,
  DEFAULT_RERANK_MODEL,
];

// 200 = direct; 3xx = redirect to the CDN (resolve endpoints redirect signed
// URLs). 401/403 = gated/private, 404 = withdrawn/renamed.
function isAvailable(status) {
  return status === 200 || (status >= 300 && status < 400);
}

async function probe(model) {
  const url = `https://huggingface.co/${model}/resolve/main/config.json`;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const response = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(20_000) });
      return { model, status: response.status, ok: isAvailable(response.status) };
    } catch (error) {
      if (attempt === 1) {
        return { model, status: 0, ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    }
  }
  return { model, status: 0, ok: false };
}

const results = [];
for (const model of models) {
  results.push(await probe(model));
}

const failed = results.filter((result) => !result.ok);
for (const result of results) {
  console.log(
    `${result.ok ? "OK  " : "FAIL"} ${result.model} (HTTP ${result.status}${result.error ? `, ${result.error}` : ""})`,
  );
}
if (failed.length > 0) {
  console.error(
    `\n${failed.length} model(s) are not anonymously downloadable. Replace or remove the affected registry entries (see src/cache/crosslingual.ts).`,
  );
  process.exit(1);
}
console.log(`\nAll ${results.length} runtime models are publicly available.`);
