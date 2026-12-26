import { statSync } from "node:fs";
import { join } from "node:path";
import { resolveModelSpec } from "./model-manifest.js";

export function modelPipelineOptions(revision?: string): { revision?: string; cache_dir?: string } | undefined {
  const cacheDir = process.env.HF_HOME;
  if (!revision && !cacheDir) return undefined;
  return { ...(revision ? { revision } : {}), ...(cacheDir ? { cache_dir: cacheDir } : {}) };
}

/** Avoid revision-blind pipeline discovery in Transformers.js 4 on offline restart. */
export function resolvePinnedModelPath(repo: string, revision?: string, cacheDir = process.env.HF_HOME): string {
  const spec = resolveModelSpec(repo);
  if (!cacheDir || !spec || spec.revision !== revision) return repo;
  const path = join(cacheDir, repo, revision);
  const required = [...spec.requiredArtifacts, "tokenizer_config.json"];
  try {
    if (
      required.every((file) => {
        const stat = statSync(join(path, file));
        return stat.isFile() && stat.size > 0;
      })
    )
      return path;
  } catch {
    // A partial cache must keep the existing download/retry path.
  }
  return repo;
}
