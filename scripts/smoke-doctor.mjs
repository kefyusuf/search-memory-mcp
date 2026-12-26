#!/usr/bin/env node
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  rmdirSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const marker = "doctor-private-sentinel";
function validateOutput(output) {
  const report = JSON.parse(output);
  assert.equal(report.schemaVersion, 1);
  assert.equal(report.ok, true);
  assert.deepEqual(
    report.checks.map((check) => check.id),
    ["node", "sqlite", "chromium"],
  );
  assert.equal(report.checks[1].status, "pass");
  assert.ok(["pass", "warn"].includes(report.checks[2].status));
  assert.ok(!output.includes(marker));
}

if (process.env.SMOKE_DOCKER_IMAGE) {
  validateOutput(
    execFileSync(
      "docker",
      ["run", "--rm", process.env.SMOKE_DOCKER_IMAGE, "node", "build/cli.js", "--doctor", "--json"],
      {
        encoding: "utf8",
        timeout: 30_000,
        windowsHide: true,
      },
    ),
  );
} else {
  const { bin } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  const entrypoint = new URL(`../${bin["search-memory-mcp"]}`, import.meta.url);
  const dir = mkdtempSync(join(tmpdir(), "search-memory-doctor-"));
  const existing = join(dir, "existing.db");
  const missing = join(dir, "missing.db");
  const sentinel = Buffer.from("Doctor must not open, repair, replace or modify this file.");
  const alias = join(dir, "linked-build");
  writeFileSync(existing, sentinel);
  try {
    symlinkSync(dirname(fileURLToPath(entrypoint)), alias, process.platform === "win32" ? "junction" : "dir");
    for (const [path, entry] of [
      [existing, fileURLToPath(entrypoint)],
      [missing, fileURLToPath(entrypoint)],
      [missing, join(alias, basename(fileURLToPath(entrypoint)))],
    ]) {
      const output = execFileSync(process.execPath, [entry, "--doctor", "--json"], {
        encoding: "utf8",
        timeout: 15_000,
        windowsHide: true,
        env: {
          ...process.env,
          CACHE_DB_PATH: path,
          HF_HOME: join(dir, "models"),
          HF_HUB_OFFLINE: "1",
          TRANSFORMERS_OFFLINE: "1",
          MAX_SESSION_NOTES: "invalid-doctor-sentinel",
          BRAVE_SEARCH_API_KEY: marker,
        },
      });
      validateOutput(output);
      assert.ok(!output.includes(dir));
      assert.deepEqual(readFileSync(existing), sentinel);
      assert.equal(existsSync(missing), false);
      assert.equal(existsSync(join(dir, "models")), false);
    }
    for (const moduleUrl of [entrypoint, new URL("../build/index.js", import.meta.url)]) {
      const output = execFileSync(
        process.execPath,
        [
          "--input-type=module",
          "--eval",
          `process.argv[1] = "missing-doctor-entrypoint"; await import(${JSON.stringify(moduleUrl.href)});`,
        ],
        {
          encoding: "utf8",
          timeout: 15_000,
          windowsHide: true,
          env: { ...process.env, CACHE_DB_PATH: missing, HF_HOME: join(dir, "models"), HF_HUB_OFFLINE: "1" },
        },
      );
      assert.equal(output, "");
      assert.equal(existsSync(missing), false);
      assert.equal(existsSync(join(dir, "models")), false);
    }
  } finally {
    if (existsSync(alias)) {
      assert.equal(lstatSync(alias).isSymbolicLink(), true);
      if (process.platform === "win32") rmdirSync(alias);
      else unlinkSync(alias);
    }
    rmSync(dir, { recursive: true, force: true });
  }
}
console.log("Doctor smoke passed: valid JSON, private output and no configured data/model initialization.");
