import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const dockerfile = readFileSync("Dockerfile", "utf8");
const compose = readFileSync("docker-compose.yml", "utf8");
const dockerignore = readFileSync(".dockerignore", "utf8");
const ciWorkflow = readFileSync(".github/workflows/ci.yml", "utf8");
const searxngSettings = readFileSync("docker/searxng/settings.yml", "utf8");

describe("Docker and Compose hardening (#175)", () => {
  it("pins every Dockerfile FROM instruction to an immutable sha256 digest", () => {
    const fromLines = dockerfile
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => /^FROM\s+/i.test(line));
    expect(fromLines.length).toBeGreaterThanOrEqual(2);
    for (const line of fromLines) {
      expect(line).toMatch(/@sha256:[0-9a-f]{64}(\s+AS\s+\w+)?$/i);
    }
  });

  it("runs runtime stage as non-root USER node with pre-created writable dirs, apt cleanup, and HEALTHCHECK NONE", () => {
    expect(dockerfile).toMatch(/^ENV\s+HF_HOME=\/home\/node\/\.cache\/huggingface\b/m);
    expect(dockerfile).toMatch(/\/home\/node\/\.cache\/huggingface/);
    expect(dockerfile).toMatch(/chown\s+-R\s+node:node/);
    expect(dockerfile).toMatch(/^USER\s+node\b/m);
    expect(dockerfile).toMatch(/rm\s+-rf\s+\/var\/lib\/apt\/lists\/\*/);
    expect(dockerfile).toMatch(/^HEALTHCHECK\s+NONE\b/m);
    expect(dockerfile).not.toMatch(/npm\s+rebuild\s+better-sqlite3/);
  });

  it("hardens docker-compose.yml without PTY, with non-root HF cache, security opts, limits, digest pin, and required secret", () => {
    expect(compose).not.toMatch(/^\s*tty:\s*true/m);
    expect(compose).not.toContain("/root/.cache/huggingface");
    expect(compose).toContain("/home/node/.cache/huggingface");
    expect(compose).toContain("duckduckgo,marginalia,bing");
    expect(compose).toMatch(/searxng\/searxng:[^@\s]+@sha256:[0-9a-f]{64}/);
    expect(compose).toMatch(/SEARXNG_SECRET:\s*"\$\{SEARXNG_SECRET:\?[^}]+\}"/);
    expect(compose).not.toContain("change-me");
    expect(searxngSettings).not.toContain("change-me");
    // Both services drop ALL capabilities, enforce no-new-privileges, and bound memory + PIDs.
    expect(compose.match(/cap_drop:/g)).toHaveLength(2);
    expect(compose.match(/no-new-privileges:true/g)).toHaveLength(2);
    expect(compose.match(/mem_limit:/g)).toHaveLength(2);
    expect(compose.match(/pids_limit:/g)).toHaveLength(2);
  });

  it("excludes tests, docs, evals, scripts, and scratch folders in .dockerignore", () => {
    for (const pattern of ["src/__tests__/", "docs/", "evals/", "scripts/", "dump/", "dumps/", ".mimosa/", ".zcode/"]) {
      expect(dockerignore).toContain(pattern);
    }
  });

  it("pins the CI postgres service image to an immutable sha256 digest", () => {
    expect(ciWorkflow).toMatch(/image:\s+postgres:17-alpine@sha256:[0-9a-f]{64}/);
  });
});
