import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { isMainModule } from "../runtime/main-module.js";

describe("main module detection", () => {
  it("recognizes an existing matching entrypoint", () => {
    expect(isMainModule(import.meta.url, fileURLToPath(import.meta.url))).toBe(true);
  });

  it("does not start an imported module when argv is absent", () => {
    expect(isMainModule(import.meta.url, undefined)).toBe(false);
  });

  it("does not throw when an eval caller supplies a non-file argument", () => {
    expect(isMainModule(import.meta.url, "missing-doctor-entrypoint")).toBe(false);
  });

  it("does not treat a different existing file as the entrypoint", () => {
    expect(isMainModule("file:///different-module.js", fileURLToPath(import.meta.url))).toBe(false);
  });
});
