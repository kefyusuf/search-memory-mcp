#!/usr/bin/env node
/**
 * CI/release gate: every runtime model in MODEL_MANIFEST must have its pinned
 * immutable revision and required artifacts anonymously downloadable.
 *
 * Run against the build output: npm run build && npm run check:models
 */
import { MODEL_MANIFEST } from "../build/cache/model-manifest.js";

// 200 = direct; 3xx = redirect to the CDN (resolve endpoints redirect signed
// URLs). 401/403 = gated/private, 404 = withdrawn/renamed.
function isAvailable(status) {
  return status === 200 || (status >= 300 && status < 400);
}

async function probeArtifact(repo, revision, artifact) {
  const url = `https://huggingface.co/${repo}/resolve/${revision}/${artifact}`;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const response = await fetch(url, { method: "HEAD", redirect: "manual", signal: AbortSignal.timeout(20_000) });
      return { repo, revision, artifact, status: response.status, ok: isAvailable(response.status) };
    } catch (error) {
      if (attempt === 1) {
        return {
          repo,
          revision,
          artifact,
          status: 0,
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    }
  }
  return { repo, revision, artifact, status: 0, ok: false };
}

const results = [];
for (const entry of MODEL_MANIFEST) {
  for (const artifact of entry.requiredArtifacts) {
    results.push(await probeArtifact(entry.repo, entry.revision, artifact));
  }
}

const failed = results.filter((result) => !result.ok);
for (const result of results) {
  console.log(
    `${result.ok ? "OK  " : "FAIL"} ${result.repo}@${result.revision.slice(0, 12)}/${result.artifact} (HTTP ${result.status}${result.error ? `, ${result.error}` : ""})`,
  );
}
if (failed.length > 0) {
  console.error(
    `\n${failed.length} pinned model artifact(s) are not anonymously downloadable. Update src/cache/model-manifest.ts via maintainer qualification.`,
  );
  process.exit(1);
}
console.log(
  `\nAll ${results.length} pinned artifacts across ${MODEL_MANIFEST.length} runtime models are publicly available.`,
);
