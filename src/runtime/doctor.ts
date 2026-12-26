import { stat } from "node:fs/promises";
import { SERVER_VERSION } from "../version.js";
import { isSupportedNodeVersion } from "./node-version.js";

export interface DiagnosticCheck {
  id: "node" | "sqlite" | "chromium";
  status: "pass" | "warn" | "fail";
  message: string;
  remediation?: string[];
}

export interface DiagnosticReport {
  schemaVersion: 1;
  version: string;
  nodeVersion: string;
  platform: string;
  arch: string;
  ok: boolean;
  checks: DiagnosticCheck[];
}

async function probeSqlite(): Promise<void> {
  const { default: Database } = await import("better-sqlite3");
  const db = new Database(":memory:");
  try {
    db.prepare("SELECT 1").get();
  } finally {
    db.close();
  }
}

async function probeChromium(): Promise<boolean> {
  const { chromium } = await import("playwright");
  return (await stat(chromium.executablePath())).isFile();
}

/** Offline probes only: never construct the server or use the configured database. */
export async function collectDiagnostics(
  options: { nodeVersion?: string; probeSqlite?: () => Promise<void>; probeChromium?: () => Promise<boolean> } = {},
): Promise<DiagnosticReport> {
  const nodeVersion = options.nodeVersion ?? process.version;
  const supported = isSupportedNodeVersion(nodeVersion);
  const checks: DiagnosticCheck[] = [
    supported
      ? { id: "node", status: "pass", message: "Node is in the supported range (>=22.22.2 <26)." }
      : {
          id: "node",
          status: "fail",
          message: "Node is outside the supported range (>=22.22.2 <26).",
          remediation: ["Use Node 24, then run npm ci in the project directory."],
        },
  ];

  try {
    await (options.probeSqlite ?? probeSqlite)();
    checks.push({ id: "sqlite", status: "pass", message: "SQLite opened and queried an in-memory database." });
  } catch {
    checks.push({
      id: "sqlite",
      status: "fail",
      message: "The better-sqlite3 native binding could not open an in-memory database.",
      remediation: [
        "Use a supported Node version and run npm ci in the project directory.",
        "If needed, install C++ build tools and run npm rebuild better-sqlite3.",
      ],
    });
  }

  let chromiumPresent = false;
  try {
    chromiumPresent = await (options.probeChromium ?? probeChromium)();
  } catch {
    // Missing files, permissions and missing Playwright all receive the same safe diagnostic.
  }
  checks.push(
    chromiumPresent
      ? {
          id: "chromium",
          status: "pass",
          message: "Chromium executable is present. Browser launch and system libraries are not tested.",
        }
      : {
          id: "chromium",
          status: "warn",
          message: "Chromium executable is unavailable. HTTP-first features do not require a browser.",
          remediation: ["Run npm ci, then npx playwright install chromium for browser-backed pages."],
        },
  );

  return {
    schemaVersion: 1,
    version: SERVER_VERSION,
    nodeVersion,
    platform: process.platform,
    arch: process.arch,
    ok: checks.every((check) => check.status !== "fail"),
    checks,
  };
}
