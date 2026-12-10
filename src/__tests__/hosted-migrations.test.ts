import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { listMigrationFiles, runHostedMigrations, verifyHostedSchema } from "../identity/migrations.js";

describe("#192 hosted Postgres migration runner and startup schema verification", () => {
  it("makes 0001 and 0002 SQL migrations idempotent with IF NOT EXISTS / OR REPLACE", () => {
    const sql0001 = readFileSync("migrations/0001-hosted-membership.sql", "utf8");
    const sql0002 = readFileSync("migrations/0002-hosted-membership-audit.sql", "utf8");

    expect(sql0001).toMatch(/CREATE TABLE IF NOT EXISTS mcp_identity\.workspaces/i);
    expect(sql0001).toMatch(/CREATE TABLE IF NOT EXISTS mcp_identity\.workspace_memberships/i);
    expect(sql0002).toMatch(/CREATE TABLE IF NOT EXISTS mcp_identity\.membership_audit/i);
    expect(sql0002).toMatch(/CREATE OR REPLACE FUNCTION mcp_identity\.record_membership_audit/i);
    expect(sql0002).toMatch(/DROP TRIGGER IF EXISTS workspace_membership_audit/i);
    expect(sql0002).toMatch(/DROP TRIGGER IF EXISTS workspace_audit/i);
  });

  it("discovers ordered migrations and applies unapplied versions under an advisory lock", async () => {
    const files = await listMigrationFiles();
    expect(files.map((f) => f.version)).toEqual(["0001-hosted-membership", "0002-hosted-membership-audit"]);

    const executed: string[] = [];
    const applied = new Map<string, string>();
    const client = {
      query: vi.fn(async (sql: string, params?: unknown[]) => {
        executed.push(sql);
        if (sql.includes("SELECT version, checksum FROM mcp_identity.schema_migrations")) {
          return { rows: [...applied.entries()].map(([version, checksum]) => ({ version, checksum })) };
        }
        if (sql.includes("INSERT INTO mcp_identity.schema_migrations") && params) {
          applied.set(String(params[0]), String(params[1]));
        }
        return { rows: [] };
      }),
      release: vi.fn(),
    };
    const pool = { connect: vi.fn(async () => client) };

    const first = await runHostedMigrations(pool as never);
    expect(first.applied).toEqual(["0001-hosted-membership", "0002-hosted-membership-audit"]);
    expect(first.skipped).toEqual([]);
    expect(executed.some((sql) => sql.includes("pg_advisory_lock"))).toBe(true);
    expect(executed.some((sql) => sql.includes("pg_advisory_unlock"))).toBe(true);

    // Re-running skips already-applied migrations without error.
    const second = await runHostedMigrations(pool as never);
    expect(second.applied).toEqual([]);
    expect(second.skipped).toEqual(["0001-hosted-membership", "0002-hosted-membership-audit"]);
  });

  it("fails closed in verifyHostedSchema when tables or 0002 audit triggers are missing", async () => {
    // Missing 0002 audit table & triggers
    const missingAuditPool = {
      query: vi.fn(async (sql: string) => {
        if (sql.includes("to_regclass")) {
          return {
            rows: [
              {
                workspaces: "mcp_identity.workspaces",
                memberships: "mcp_identity.workspace_memberships",
                audit: null,
              },
            ],
          };
        }
        return { rows: [] };
      }),
    };
    await expect(verifyHostedSchema(missingAuditPool as never)).rejects.toThrow(/membership_audit/);

    // Tables present, but audit triggers missing
    const missingTriggersPool = {
      query: vi.fn(async (sql: string) => {
        if (sql.includes("to_regclass")) {
          return {
            rows: [
              {
                workspaces: "mcp_identity.workspaces",
                memberships: "mcp_identity.workspace_memberships",
                audit: "mcp_identity.membership_audit",
              },
            ],
          };
        }
        return { rows: [{ tgname: "workspace_audit", tgenabled: "O" }] };
      }),
    };
    await expect(verifyHostedSchema(missingTriggersPool as never)).rejects.toThrow(/workspace_membership_audit/);

    // Complete schema passes
    const healthyPool = {
      query: vi.fn(async (sql: string) => {
        if (sql.includes("to_regclass")) {
          return {
            rows: [
              {
                workspaces: "mcp_identity.workspaces",
                memberships: "mcp_identity.workspace_memberships",
                audit: "mcp_identity.membership_audit",
              },
            ],
          };
        }
        return {
          rows: [
            { tgname: "workspace_audit", tgenabled: "O" },
            { tgname: "workspace_membership_audit", tgenabled: "O" },
          ],
        };
      }),
    };
    await expect(verifyHostedSchema(healthyPool as never)).resolves.toBeUndefined();
  });
});
