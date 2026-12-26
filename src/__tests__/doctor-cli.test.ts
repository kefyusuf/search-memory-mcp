import { describe, expect, it, vi } from "vitest";
import { runCli } from "../cli.js";
import type { DiagnosticReport } from "../runtime/doctor.js";

const report: DiagnosticReport = {
  schemaVersion: 1,
  version: "1.2.0",
  nodeVersion: "v24.22.0",
  platform: "linux",
  arch: "x64",
  ok: false,
  checks: [{ id: "sqlite", status: "fail", message: "SQLite unavailable.", remediation: ["Run npm ci."] }],
};

describe("CLI dispatch", () => {
  it.each(["backup", "restore"])("dispatches %s without starting MCP or doctor", async (operation) => {
    const recover = vi.fn(async () => 0);
    const startServer = vi.fn();
    const diagnose = vi.fn();
    const args = [operation, "--source", "one.db", "--destination", "two.db", "--source-stopped"];
    expect(await runCli(args, { recover, startServer, diagnose })).toBe(0);
    expect(recover).toHaveBeenCalledWith(
      args,
      expect.objectContaining({ stdout: expect.any(Function), stderr: expect.any(Function) }),
    );
    expect(startServer).not.toHaveBeenCalled();
    expect(diagnose).not.toHaveBeenCalled();
  });

  it("sanitizes a recovery adapter startup failure", async () => {
    let errors = "";
    expect(
      await runCli(["backup"], {
        recover: async () => {
          throw new Error("private-recovery-installation-detail");
        },
        stderr: (text) => {
          errors += text;
        },
      }),
    ).toBe(1);
    expect(errors).toContain("--doctor");
    expect(errors).not.toContain("private-recovery-installation-detail");
  });

  it("prints only a JSON diagnostic report and exits 1 on required failure", async () => {
    let stdout = "";
    let stderr = "";
    const startServer = vi.fn();
    const code = await runCli(["--doctor", "--json"], {
      diagnose: async () => report,
      startServer,
      stdout: (text) => {
        stdout += text;
      },
      stderr: (text) => {
        stderr += text;
      },
    });

    expect(code).toBe(1);
    expect(JSON.parse(stdout)).toEqual(report);
    expect(stderr).toBe("");
    expect(startServer).not.toHaveBeenCalled();
  });

  it("delegates no-argument startup without printing diagnostics into MCP stdout", async () => {
    const startServer = vi.fn();
    const diagnose = vi.fn();
    const stdout = vi.fn();
    const stderr = vi.fn();
    expect(await runCli([], { startServer, diagnose, stdout, stderr })).toBe(0);
    expect(startServer).toHaveBeenCalledOnce();
    expect(diagnose).not.toHaveBeenCalled();
    expect(stdout).not.toHaveBeenCalled();
    expect(stderr).not.toHaveBeenCalled();
  });

  it.each([["--json"], ["--unknown"], ["--doctor", "--unknown"], ["--doctor", "--doctor"]])(
    "rejects invalid arguments before starting any resource: %j",
    async (...args) => {
      const startServer = vi.fn();
      const diagnose = vi.fn();
      const stdout = vi.fn();
      const stderr = vi.fn();
      expect(await runCli(args, { startServer, diagnose, stdout, stderr })).toBe(2);
      expect(startServer).not.toHaveBeenCalled();
      expect(diagnose).not.toHaveBeenCalled();
      expect(stdout).not.toHaveBeenCalled();
      expect(stderr).toHaveBeenCalledWith(expect.stringContaining("Usage:"));
    },
  );

  it("prints actionable human diagnostics", async () => {
    let output = "";
    const code = await runCli(["--doctor"], {
      diagnose: async () => report,
      stdout: (text) => {
        output += text;
      },
    });
    expect(code).toBe(1);
    expect(output).toContain("[FAIL] sqlite");
    expect(output).toContain("Run npm ci.");
  });

  it("exits 0 when required checks pass even if an optional check warns", async () => {
    const healthy: DiagnosticReport = {
      ...report,
      ok: true,
      checks: [{ id: "chromium", status: "warn", message: "Optional browser unavailable." }],
    };
    expect(await runCli(["--json", "--doctor"], { diagnose: async () => healthy, stdout: () => {} })).toBe(0);
  });

  it("handles startup failure without writing a stack or secret into either stream", async () => {
    let output = "";
    let errors = "";
    const code = await runCli([], {
      startServer: () => {
        throw new Error("private-startup-token");
      },
      stdout: (text) => {
        output += text;
      },
      stderr: (text) => {
        errors += text;
      },
    });
    expect(code).toBe(1);
    expect(output).toBe("");
    expect(errors).toContain("--doctor");
    expect(errors).not.toContain("private-startup-token");
  });

  it("reports an unexpected diagnostic failure only on stderr", async () => {
    const stdout = vi.fn();
    const stderr = vi.fn();
    expect(
      await runCli(["--doctor", "--json"], {
        diagnose: async () => {
          throw new Error("private-diagnostic-token");
        },
        stdout,
        stderr,
      }),
    ).toBe(1);
    expect(stdout).not.toHaveBeenCalled();
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining("Reinstall"));
    expect(stderr.mock.calls.flat().join(" ")).not.toContain("private-diagnostic-token");
  });
});
