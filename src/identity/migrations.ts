import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Pool, PoolClient } from "pg";

const MIGRATION_LOCK_KEY = 738_291_401;
const DEFAULT_MIGRATIONS_DIR = fileURLToPath(new URL("../../migrations", import.meta.url));
const REQUIRED_TRIGGERS = ["workspace_audit", "workspace_membership_audit"] as const;

export type MigrationFile = {
  version: string;
  path: string;
  sql: string;
  checksum: string;
};

export type MigrationResult = {
  applied: string[];
  skipped: string[];
  latestVersion: string | null;
};

export async function listMigrationFiles(dir: string = DEFAULT_MIGRATIONS_DIR): Promise<MigrationFile[]> {
  const entries = (await readdir(dir)).filter((name) => name.endsWith(".sql")).sort();
  const files: MigrationFile[] = [];
  for (const entry of entries) {
    const fullPath = join(dir, entry);
    const sql = await readFile(fullPath, "utf8");
    const version = basename(entry, ".sql");
    const checksum = createHash("sha256").update(sql.replace(/\r\n/g, "\n")).digest("hex");
    files.push({ version, path: fullPath, sql, checksum });
  }
  return files;
}

/**
 * Applies all pending hosted PostgreSQL migrations idempotently under a
 * session-level advisory lock so concurrent startups never race into partial schema.
 */
export async function runHostedMigrations(
  pool: Pick<Pool, "connect">,
  options: { migrationsDir?: string } = {},
): Promise<MigrationResult> {
  const files = await listMigrationFiles(options.migrationsDir);
  const client: PoolClient = await pool.connect();
  const applied: string[] = [];
  const skipped: string[] = [];

  try {
    await client.query(`SELECT pg_advisory_lock(${MIGRATION_LOCK_KEY})`);
    try {
      await client.query("CREATE SCHEMA IF NOT EXISTS mcp_identity");
      await client.query(`
        CREATE TABLE IF NOT EXISTS mcp_identity.schema_migrations (
          version text PRIMARY KEY,
          checksum text NOT NULL,
          applied_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp()
        )
      `);

      const existing = await client.query<{ version: string; checksum: string }>(
        "SELECT version, checksum FROM mcp_identity.schema_migrations",
      );
      const recorded = new Map(existing.rows.map((row) => [row.version, row.checksum]));

      for (const file of files) {
        const previousChecksum = recorded.get(file.version);
        if (previousChecksum !== undefined) {
          if (previousChecksum !== file.checksum) {
            throw new Error(
              `Migration checksum mismatch for ${file.version}: database has ${previousChecksum.slice(0, 12)}…, file has ${file.checksum.slice(0, 12)}…`,
            );
          }
          skipped.push(file.version);
          continue;
        }

        await client.query(file.sql);
        await client.query(
          "INSERT INTO mcp_identity.schema_migrations (version, checksum) VALUES ($1, $2) ON CONFLICT (version) DO NOTHING",
          [file.version, file.checksum],
        );
        applied.push(file.version);
      }

      return {
        applied,
        skipped,
        latestVersion: files.length > 0 ? files[files.length - 1].version : null,
      };
    } finally {
      await client.query(`SELECT pg_advisory_unlock(${MIGRATION_LOCK_KEY})`).catch(() => {
        /* lock is released automatically when connection closes */
      });
    }
  } finally {
    client.release();
  }
}

/**
 * Verifies at hosted startup that required identity tables (0001) and enabled
 * audit triggers (0002) exist. Works with both the low-privilege membership
 * reader role and the operator role; fails closed on any missing or stale object.
 */
export async function verifyHostedSchema(pool: Pick<Pool, "query">): Promise<void> {
  const tableCheck = await pool.query<{
    workspaces: string | null;
    memberships: string | null;
    audit: string | null;
  }>(`
    SELECT
      to_regclass('mcp_identity.workspaces')::text AS workspaces,
      to_regclass('mcp_identity.workspace_memberships')::text AS memberships,
      to_regclass('mcp_identity.membership_audit')::text AS audit
  `);
  const row = tableCheck.rows[0];
  const missingTables: string[] = [];
  if (!row?.workspaces) missingTables.push("mcp_identity.workspaces");
  if (!row?.memberships) missingTables.push("mcp_identity.workspace_memberships");
  if (!row?.audit) missingTables.push("mcp_identity.membership_audit");
  if (missingTables.length > 0) {
    throw new Error(
      `Hosted Postgres schema is incomplete (missing tables: ${missingTables.join(", ")}). Run 'npm run migrate:hosted' before starting the server.`,
    );
  }

  const triggerCheck = await pool.query<{ tgname: string; tgenabled: string }>(`
    SELECT t.tgname, t.tgenabled::text AS tgenabled
    FROM pg_catalog.pg_trigger t
    JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'mcp_identity'
      AND NOT t.tgisinternal
      AND c.relname IN ('workspaces', 'workspace_memberships')
  `);
  const enabledTriggers = new Set(
    triggerCheck.rows.filter((trigger) => trigger.tgenabled !== "D").map((trigger) => trigger.tgname),
  );
  const missingTriggers = REQUIRED_TRIGGERS.filter((name) => !enabledTriggers.has(name));
  if (missingTriggers.length > 0) {
    throw new Error(
      `Hosted Postgres audit triggers are missing or disabled (${missingTriggers.join(", ")}). Apply migration 0002 via 'npm run migrate:hosted' before starting the server.`,
    );
  }
}
