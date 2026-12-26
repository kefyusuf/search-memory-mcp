#!/usr/bin/env node
/**
 * Verifies the npm publish tarball contents via `npm pack --dry-run --json`
 * so missing build/migration artifacts or accidentally packaged secrets/tests
 * fail CI and release workflows before publishing.
 */
import { execFileSync } from "node:child_process";

const REQUIRED_FILES = [
  "package.json",
  "README.md",
  "LICENSE",
  "SECURITY.md",
  "build/index.js",
  "build/cli.js",
  "build/runtime/doctor.js",
  "build/runtime/main-module.js",
  "build/runtime/node-version.js",
  "build/runtime/recovery-cli.js",
  "build/cache/pinned-model-path.js",
  "build/storage/sqlite-recovery.js",
  "build/storage/recovery-error.js",
  "build/hosted/server.js",
  "migrations/0001-hosted-membership.sql",
  "migrations/0002-hosted-membership-audit.sql",
];

const FORBIDDEN_PATTERNS = [
  /^src\//,
  /__tests__\//,
  /\.test\./,
  /^\.env/,
  /\.db(-wal|-shm|-journal)?$/,
  /^docs\/handoff\.md$/,
  /^coverage\//,
  /^evals\//,
];

const raw =
  process.platform === "win32"
    ? execFileSync(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", "npm pack --dry-run --json --ignore-scripts"], {
        encoding: "utf8",
      })
    : execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], {
        encoding: "utf8",
      });
const jsonStart = raw.indexOf("[");
if (jsonStart < 0) {
  console.error("verify-pack: could not locate JSON output from npm pack --dry-run --json");
  process.exit(1);
}
const parsed = JSON.parse(raw.slice(jsonStart));
const entry = Array.isArray(parsed) ? parsed[0] : null;
if (!entry || !Array.isArray(entry.files)) {
  console.error("verify-pack: unexpected npm pack JSON shape");
  process.exit(1);
}

const packedPaths = new Set(entry.files.map((f) => f.path));
const missing = REQUIRED_FILES.filter((file) => !packedPaths.has(file));
const forbidden = [...packedPaths].filter((file) => FORBIDDEN_PATTERNS.some((pattern) => pattern.test(file)));

if (missing.length > 0) {
  console.error(`verify-pack: missing required files in tarball: ${missing.join(", ")}`);
  process.exit(1);
}
if (forbidden.length > 0) {
  console.error(`verify-pack: forbidden files included in tarball: ${forbidden.join(", ")}`);
  process.exit(1);
}

console.log(`verify-pack passed: ${entry.files.length} files (${entry.size} bytes packed).`);
