import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, expect, vi } from "vitest";
import { DEFAULT_EMBEDDING_SPEC, MODEL_MANIFEST } from "../cache/model-manifest.js";
import { resolvePinnedModelPath, modelPipelineOptions } from "../cache/pinned-model-path.js";

describe("pinned model cache discovery (#259)", () => {
  it("passes an explicit HF_HOME to actual artifact downloads without losing the revision", () => {
    vi.stubEnv("HF_HOME", "owned-cache");
    try {
      expect(modelPipelineOptions("immutable-revision")).toEqual({
        revision: "immutable-revision",
        cache_dir: "owned-cache",
      });
      expect(modelPipelineOptions()).toEqual({ cache_dir: "owned-cache" });
      vi.stubEnv("HF_HOME", "");
      expect(modelPipelineOptions("immutable-revision")).toEqual({ revision: "immutable-revision" });
      expect(modelPipelineOptions()).toBeUndefined();
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it("resolves complete immutable caches consistently for every registered pipeline role", () => {
    const root = mkdtempSync(join(tmpdir(), "pinned-model-roles-"));
    try {
      for (const spec of MODEL_MANIFEST) {
        const path = join(root, spec.repo, spec.revision);
        mkdirSync(join(path, "onnx"), { recursive: true });
        for (const file of [...spec.requiredArtifacts, "tokenizer_config.json"])
          writeFileSync(join(path, file), "fixture");
        expect(resolvePinnedModelPath(spec.repo, spec.revision, root)).toBe(path);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  it("uses only a complete explicitly selected immutable cache directory", () => {
    const root = mkdtempSync(join(tmpdir(), "pinned-embedding-"));
    const spec = DEFAULT_EMBEDDING_SPEC;
    const path = join(root, spec.repo, spec.revision);
    try {
      expect(resolvePinnedModelPath(spec.repo, spec.revision, root)).toBe(spec.repo);
      mkdirSync(join(path, "onnx"), { recursive: true });
      for (const file of spec.requiredArtifacts) writeFileSync(join(path, file), "fixture");
      expect(resolvePinnedModelPath(spec.repo, spec.revision, root)).toBe(spec.repo);
      writeFileSync(join(path, "tokenizer_config.json"), "{}");
      expect(resolvePinnedModelPath(spec.repo, spec.revision, root)).toBe(path);
      expect(resolvePinnedModelPath(spec.repo, "different-revision", root)).toBe(spec.repo);
      expect(resolvePinnedModelPath("custom/model", spec.revision, root)).toBe("custom/model");
      expect(resolvePinnedModelPath(spec.repo, spec.revision, "")).toBe(spec.repo);
      writeFileSync(join(path, "config.json"), "");
      expect(resolvePinnedModelPath(spec.repo, spec.revision, root)).toBe(spec.repo);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
