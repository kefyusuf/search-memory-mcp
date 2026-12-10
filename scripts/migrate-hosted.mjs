#!/usr/bin/env node
/**
 * Idempotent, advisory-locked PostgreSQL migration runner for hosted deployments.
 * Usage:
 *   HOSTED_ADMIN_DATABASE_URL=postgres://... npm run migrate:hosted
 *   # or:
 *   HOSTED_MIGRATION_DATABASE_URL=postgres://... node scripts/migrate-hosted.mjs
 */
import { Pool } from "pg";
import { resolvePostgresSsl } from "../build/hosted/config.js";
import { runHostedMigrations, verifyHostedSchema } from "../build/identity/migrations.js";

const connectionString = (
  process.env.HOSTED_MIGRATION_DATABASE_URL ??
  process.env.HOSTED_ADMIN_DATABASE_URL ??
  ""
).trim();
if (!connectionString) {
  console.error("Set HOSTED_MIGRATION_DATABASE_URL (or HOSTED_ADMIN_DATABASE_URL) before running migrations.");
  process.exit(1);
}

const ssl = resolvePostgresSsl(process.env);
const pool = new Pool({
  connectionString,
  ssl,
  max: 2,
  connectionTimeoutMillis: 5_000,
});

try {
  const result = await runHostedMigrations(pool);
  await verifyHostedSchema(pool);
  console.log(
    `Hosted migrations complete (applied: ${result.applied.length ? result.applied.join(", ") : "none"}; skipped: ${result.skipped.length ? result.skipped.join(", ") : "none"}; latest: ${result.latestVersion ?? "none"}).`,
  );
} catch (error) {
  console.error("Hosted migration failed:", error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
} finally {
  await pool.end();
}
