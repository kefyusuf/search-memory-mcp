import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const releaseWorkflow = readFileSync(".github/workflows/release.yml", "utf8");
const dockerWorkflow = readFileSync(".github/workflows/docker.yml", "utf8");
const ciWorkflow = readFileSync(".github/workflows/ci.yml", "utf8");
const vitestConfig = readFileSync("vitest.config.js", "utf8");
const evalQualityScript = readFileSync("scripts/eval-quality.mjs", "utf8");

describe("CI, release, SAST, and quality gate hardening (#176)", () => {
  it("protects release.yml with environment, full verification, concurrency, timeouts, and no mutable npm@11", () => {
    expect(releaseWorkflow).toMatch(/environment:\s*release\b/);
    expect(releaseWorkflow).toMatch(/concurrency:/);
    expect(releaseWorkflow).toMatch(/timeout-minutes:/);
    expect(releaseWorkflow).not.toMatch(/npm\s+install\s+-g\s+npm@11\b/);
    expect(releaseWorkflow).toContain("npm test");
    expect(releaseWorkflow).toContain("npm run typecheck");
    expect(releaseWorkflow).toContain("npm run lint");
    expect(releaseWorkflow).toContain("npm run smoke:mcp");
    expect(releaseWorkflow).toContain("npm audit --audit-level=moderate");
    // package.json <-> server.json version check must run on workflow_dispatch too, not only tags.
    expect(releaseWorkflow).not.toMatch(
      /Check tag matches package\.json and server\.json[\s\S]{0,80}if:\s*github\.ref_type\s*==\s*'tag'/,
    );
  });

  it("hardens docker.yml with least-privilege split, Trivy CVE scan, SBOM, provenance, concurrency, and timeouts", () => {
    expect(dockerWorkflow).toMatch(/^permissions:\s*\r?\n\s+contents:\s*read/m);
    expect(dockerWorkflow).toMatch(/concurrency:/);
    expect(dockerWorkflow).toMatch(/timeout-minutes:/);
    expect(dockerWorkflow).toMatch(/aquasecurity\/trivy-action@[0-9a-f]{40}/);
    expect(dockerWorkflow).toContain("sbom: true");
    expect(dockerWorkflow).toContain("provenance: mode=max");
    // The PR-facing `image` job must NOT request packages: write.
    const imageJobBlock = dockerWorkflow.split(/^\s{2}publish:/m)[0] ?? "";
    expect(imageJobBlock).not.toMatch(/^\s+packages:\s*write/m);
    const publishJobBlock = dockerWorkflow.split(/^\s{2}publish:/m)[1] ?? "";
    expect(publishJobBlock).toMatch(/^\s+packages:\s*write/m);
    expect(publishJobBlock).toContain("github.event_name != 'pull_request'");
  });

  it("ships SHA-pinned CodeQL and dependency-review workflows", () => {
    expect(existsSync(".github/workflows/codeql.yml")).toBe(true);
    expect(existsSync(".github/workflows/dependency-review.yml")).toBe(true);
    const codeql = readFileSync(".github/workflows/codeql.yml", "utf8");
    const depReview = readFileSync(".github/workflows/dependency-review.yml", "utf8");

    expect(codeql).toMatch(/github\/codeql-action\/init@[0-9a-f]{40}/);
    expect(codeql).toMatch(/github\/codeql-action\/analyze@[0-9a-f]{40}/);
    expect(codeql).toContain("javascript-typescript");
    expect(codeql).toContain("actions");
    expect(codeql).toMatch(/timeout-minutes:/);

    expect(depReview).toMatch(/actions\/dependency-review-action@[0-9a-f]{40}/);
    expect(depReview).toMatch(/timeout-minutes:/);
  });

  it("configures vitest coverage include/exclude and enforcing thresholds", () => {
    expect(vitestConfig).toContain("include:");
    expect(vitestConfig).toContain("exclude:");
    expect(vitestConfig).toContain("thresholds:");
  });

  it("adds macOS, Node engine matrix, and tarball verification to ci.yml", () => {
    expect(ciWorkflow).toMatch(/test-macos:/);
    expect(ciWorkflow).toContain("macos-latest");
    expect(ciWorkflow).toMatch(/test-node-matrix:/);
    expect(ciWorkflow).toContain("22.22.2");
    expect(ciWorkflow).toContain("scripts/verify-pack.mjs");
    expect(existsSync("scripts/verify-pack.mjs")).toBe(true);
  });

  it("makes eval-quality.mjs exit non-zero on regression or negative failure", () => {
    expect(evalQualityScript).toContain("process.exitCode = 1");
    expect(() =>
      execFileSync(process.execPath, ["scripts/eval-quality.mjs", "--min-ndcg", "1.01"], {
        stdio: "pipe",
      }),
    ).toThrow();
  });
});
