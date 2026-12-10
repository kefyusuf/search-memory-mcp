import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { PoolConfig } from "pg";
import type { AdminRateLimit } from "./admin-rate-limit.js";
import type { RateLimits } from "../runtime/invocation-admission.js";
import { validKid } from "../runtime/jwt-key-ring.js";

/**
 * Hosted bootstrap config resolution (ADR-0002, ADR-0005). Pure helpers so the
 * security-relevant policy can be unit tested without spawning the server or a
 * membership database. The bootstrap script wires these into the live process.
 */

/**
 * Opt-in sliding-window rate policy. Omitting HOSTED_RATE_WINDOW_MS preserves
 * concurrency-only admission; setting it requires every dimension budget
 * explicitly (ADR-0002:73). Throws on an invalid configured value.
 */
export function resolveRateLimits(env: NodeJS.ProcessEnv): RateLimits | undefined {
  const windowMs = (env.HOSTED_RATE_WINDOW_MS ?? "").trim();
  if (!windowMs) return undefined;
  return {
    global: positiveInt(env, "HOSTED_RATE_GLOBAL"),
    tenant: positiveInt(env, "HOSTED_RATE_TENANT"),
    workspace: positiveInt(env, "HOSTED_RATE_WORKSPACE"),
    principal: positiveInt(env, "HOSTED_RATE_PRINCIPAL"),
    windowMs: positiveInt(env, "HOSTED_RATE_WINDOW_MS"),
  };
}

function positiveInt(env: NodeJS.ProcessEnv, name: string): number {
  const raw = (env[name] ?? "").trim();
  const value = Number(raw);
  if (!raw || !Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`Hosted rate limit ${name} must be a positive integer.`);
  }
  return value;
}

/**
 * Admin/provisioning bind defaults to loopback, independent of the public MCP
 * HOSTED_BIND, so the operator-token surface is not exposed by default (ADR-0006).
 */
export function resolveAdminBind(env: NodeJS.ProcessEnv): string {
  return (env.HOSTED_ADMIN_BIND ?? "").trim() || "127.0.0.1";
}

/** Operator bearer token guards the provisioning surface; require a non-trivial secret. */
const ADMIN_TOKEN_MIN_LENGTH = 32;
const ADMIN_TOKEN_MIN_DISTINCT_CHARS = 10;

export function isValidAdminToken(token: string): boolean {
  // Length alone accepts "a".repeat(32); character diversity rejects
  // low-entropy placeholders while still passing random hex/base64 secrets.
  return token.length >= ADMIN_TOKEN_MIN_LENGTH && new Set(token).size >= ADMIN_TOKEN_MIN_DISTINCT_CHARS;
}

/** Conservative default throttle for the admin surface when no explicit env limit is configured. */
export const DEFAULT_ADMIN_RATE_LIMIT: AdminRateLimit = Object.freeze({
  limit: 60,
  windowMs: 60_000,
});

/**
 * Sliding-window throttle for the admin surface (ADR-0006). Defaults to a
 * conservative limit when unset; when overriding via env, both variables must
 * be set together so a partial or invalid pair fails fast at startup.
 */
export function resolveAdminRateLimit(env: NodeJS.ProcessEnv): AdminRateLimit {
  const limitRaw = (env.HOSTED_ADMIN_RATE_LIMIT ?? "").trim();
  const windowRaw = (env.HOSTED_ADMIN_RATE_WINDOW_MS ?? "").trim();
  if (!limitRaw && !windowRaw) return DEFAULT_ADMIN_RATE_LIMIT;
  return {
    limit: positiveInt(env, "HOSTED_ADMIN_RATE_LIMIT"),
    windowMs: positiveInt(env, "HOSTED_ADMIN_RATE_WINDOW_MS"),
  };
}

/**
 * Verified TLS configuration for hosted PostgreSQL pools.
 * Loopback DSNs may omit TLS (returns undefined); remote DSNs must enable
 * verified TLS via HOSTED_DB_SSL=true|1|require|verify-full (optionally with
 * HOSTED_DB_SSL_CA_FILE). Disabling certificate verification is always rejected.
 */
export function resolvePostgresSsl(env: NodeJS.ProcessEnv): PoolConfig["ssl"] {
  const raw = (env.HOSTED_DB_SSL ?? "").trim().toLowerCase();
  const caFile = (env.HOSTED_DB_SSL_CA_FILE ?? "").trim();

  if (!raw && !caFile) return undefined;
  if (raw === "false" || raw === "0" || raw === "disable") {
    if (caFile) {
      throw new Error("HOSTED_DB_SSL_CA_FILE cannot be combined with HOSTED_DB_SSL=false.");
    }
    return undefined;
  }

  const enabled = !raw || raw === "true" || raw === "1" || raw === "require" || raw === "verify-full";
  if (!enabled) {
    throw new Error(
      `HOSTED_DB_SSL must be one of true, 1, require, verify-full, false, 0 (got ${JSON.stringify(env.HOSTED_DB_SSL)}); unverified TLS is never allowed.`,
    );
  }

  if (caFile) {
    return { rejectUnauthorized: true, ca: readFileSync(caFile, "utf8") };
  }
  return { rejectUnauthorized: true };
}

/** Deterministic RFC-safe key ID derived from a SPKI PEM public key. */
export function deriveKeyId(publicKeyPem: string): string {
  return createHash("sha256").update(publicKeyPem.trim()).digest("base64url").slice(0, 16);
}

/**
 * Validates a TCP port number from an environment variable. Rejects NaN,
 * floats, negative numbers, and out-of-range values before any socket binds.
 */
export function resolvePort(
  raw: string | undefined,
  name: string,
  options: { defaultPort?: number; allowZero?: boolean } = {},
): number {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) {
    if (options.defaultPort !== undefined) return options.defaultPort;
    throw new Error(`Hosted port ${name} is required.`);
  }
  const value = Number(trimmed);
  const min = options.allowZero ? 0 : 1;
  if (!Number.isSafeInteger(value) || value < min || value > 65_535) {
    throw new Error(`Hosted port ${name} must be an integer between ${min} and 65535 (got ${JSON.stringify(raw)}).`);
  }
  return value;
}

/**
 * Parses optional comma-separated `kid=/path/to/public.spki` entries from
 * HOSTED_ADDITIONAL_PUBLIC_KEYS to support zero-downtime key rotation.
 */
export function resolveAdditionalPublicKeySpecs(env: NodeJS.ProcessEnv): Array<{ kid: string; file: string }> {
  const raw = (env.HOSTED_ADDITIONAL_PUBLIC_KEYS ?? "").trim();
  if (!raw) return [];
  return raw
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const idx = entry.indexOf("=");
      if (idx <= 0 || idx === entry.length - 1) {
        throw new Error(
          `HOSTED_ADDITIONAL_PUBLIC_KEYS entries must be formatted as kid=/path/to/public.spki (got ${JSON.stringify(entry)}).`,
        );
      }
      const kid = entry.slice(0, idx).trim();
      const file = entry.slice(idx + 1).trim();
      if (!validKid(kid) || !file) {
        throw new Error(`Invalid key entry in HOSTED_ADDITIONAL_PUBLIC_KEYS: ${JSON.stringify(entry)}.`);
      }
      return { kid, file };
    });
}
