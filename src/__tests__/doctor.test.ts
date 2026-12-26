import { describe, expect, it } from "vitest";
import { collectDiagnostics } from "../runtime/doctor.js";

describe("installation diagnostics", () => {
  it("reports an unsupported runtime independently of SQLite and optional Chromium", async () => {
    const report = await collectDiagnostics({
      nodeVersion: "v26.8.2",
      probeSqlite: async () => {},
      probeChromium: async () => false,
    });

    expect(report.schemaVersion).toBe(1);
    expect(report.ok).toBe(false);
    expect(report.checks).toMatchObject([
      { id: "node", status: "fail" },
      { id: "sqlite", status: "pass" },
      { id: "chromium", status: "warn" },
    ]);
    expect(report.checks[0]?.remediation?.join(" ")).toContain("Node 24");
    expect(report.checks[2]?.remediation?.join(" ")).toContain("playwright install chromium");
  });

  it("keeps missing Chromium optional on an otherwise usable installation", async () => {
    const report = await collectDiagnostics({
      nodeVersion: "v24.22.0",
      probeSqlite: async () => {},
      probeChromium: async () => false,
    });
    expect(report.ok).toBe(true);
    expect(report.checks.map(({ id, status }) => ({ id, status }))).toEqual([
      { id: "node", status: "pass" },
      { id: "sqlite", status: "pass" },
      { id: "chromium", status: "warn" },
    ]);
  });

  it("reports binding failure without including private error details", async () => {
    const marker = "private-token-at-C:/Users/someone";
    const report = await collectDiagnostics({
      nodeVersion: "v24.22.0",
      probeSqlite: async () => {
        throw new Error(marker);
      },
      probeChromium: async () => true,
    });
    expect(report.ok).toBe(false);
    expect(report.checks[1]).toMatchObject({ id: "sqlite", status: "fail" });
    expect(report.checks[1]?.remediation?.join(" ")).toContain("npm rebuild better-sqlite3");
    expect(JSON.stringify(report)).not.toContain(marker);
    expect(report.checks[2]?.status).toBe("pass");
  });

  it("sanitizes optional browser inspection errors and keeps them warnings", async () => {
    const report = await collectDiagnostics({
      nodeVersion: "v24.22.0",
      probeSqlite: async () => {},
      probeChromium: async () => {
        throw new Error("private-browser-path");
      },
    });
    expect(report.ok).toBe(true);
    expect(report.checks[2]?.status).toBe("warn");
    expect(JSON.stringify(report)).not.toContain("private-browser-path");
  });

  it("probes the real native binding in memory without constructing the server", async () => {
    const report = await collectDiagnostics({ nodeVersion: "v24.22.0" });
    expect(report.ok).toBe(true);
    expect(report.checks[1]?.status).toBe("pass");
    expect(["pass", "warn"]).toContain(report.checks[2]?.status);
    expect(report.version).toMatch(/^\d+\.\d+\.\d+/);
  });
});
