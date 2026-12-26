import { describe, expect, it, vi } from "vitest";
import { runRecoveryCli } from "../runtime/recovery-cli.js";
import { RecoveryError } from "../storage/recovery-error.js";
import type { RecoveryReport } from "../storage/sqlite-recovery.js";

const success: RecoveryReport = {
  schemaVersion: 1,
  operation: "backup",
  ok: true,
  databaseSchemaVersion: 2,
  bytes: 4096,
  directorySynced: true,
  warnings: [],
};

describe("backup/restore CLI", () => {
  it("requires source, destination and an explicit stopped-source acknowledgement", async () => {
    const recover = vi.fn();
    const stdout = vi.fn();
    const stderr = vi.fn();
    expect(
      await runRecoveryCli(["backup", "--source", "one.db", "--destination", "two.db"], { recover, stdout, stderr }),
    ).toBe(2);
    expect(recover).not.toHaveBeenCalled();
    expect(stdout).not.toHaveBeenCalled();
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining("--source-stopped"));
  });

  it("passes explicit paths to recovery and emits one structured success report", async () => {
    let output = "";
    const recover = vi.fn(async () => success);
    const code = await runRecoveryCli(
      ["backup", "--source", "one.db", "--destination", "two.db", "--source-stopped", "--json"],
      {
        recover,
        stdout: (text) => {
          output += text;
        },
      },
    );
    expect(code).toBe(0);
    expect(recover).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: "backup",
        source: "one.db",
        destination: "two.db",
        sourceStopped: true,
        signal: expect.any(AbortSignal),
      }),
    );
    expect(JSON.parse(output)).toEqual(success);
    expect(output).not.toContain("one.db");
    expect(output).not.toContain("two.db");
  });

  it.each([
    ["restore", "--source", "one.db", "--source-stopped"],
    ["backup", "--source", "--destination", "two.db", "--source-stopped"],
    ["backup", "--source", "one.db", "--source", "other.db", "--destination", "two.db", "--source-stopped"],
    ["backup", "--source", "one.db", "--destination", "two.db", "--source-stopped", "--unknown"],
    ["--doctor"],
  ])("rejects invalid or ambiguous syntax before touching storage: %j", async (...args) => {
    const recover = vi.fn();
    expect(await runRecoveryCli(args, { recover, stdout: () => {}, stderr: () => {} })).toBe(2);
    expect(recover).not.toHaveBeenCalled();
  });

  it("renders safe failure JSON without propagating raw exception details", async () => {
    let output = "";
    const code = await runRecoveryCli(
      ["restore", "--source", "private-one.db", "--destination", "private-two.db", "--source-stopped", "--json"],
      {
        recover: async () => {
          throw new Error("private-token-at-C:/Users/someone");
        },
        stdout: (text) => {
          output += text;
        },
      },
    );
    expect(code).toBe(1);
    expect(JSON.parse(output)).toMatchObject({ operation: "restore", ok: false, error: { code: "operation_failed" } });
    expect(output).not.toContain("private-token");
    expect(output).not.toContain("private-one.db");
  });

  it("reports cancellation with exit code 130 and removes its signal listener", async () => {
    const before = process.listenerCount("SIGINT");
    const code = await runRecoveryCli(["backup", "--source", "one.db", "--destination", "two.db", "--source-stopped"], {
      recover: async () => {
        throw new RecoveryError("cancelled");
      },
      stdout: () => {},
    });
    expect(code).toBe(130);
    expect(process.listenerCount("SIGINT")).toBe(before);
  });

  it("reports directory durability warnings without claiming full directory sync", async () => {
    let output = "";
    expect(
      await runRecoveryCli(["backup", "--source", "one.db", "--destination", "two.db", "--source-stopped"], {
        recover: async () => ({ ...success, directorySynced: false, warnings: ["directory_sync_unavailable"] }),
        stdout: (text) => {
          output += text;
        },
      }),
    ).toBe(0);
    expect(output).toContain("directory_sync_unavailable");
  });
});
