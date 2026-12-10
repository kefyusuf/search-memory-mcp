import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { SignJWT } from "jose";
import { Pool } from "pg";
import { AdminRateLimiter, type AdminRateLimit } from "./admin-rate-limit.js";
import { panelHtml } from "./panel.js";
import type { UsageSnapshot } from "./usage.js";

export type ProvisioningOptions = {
  adminPort: number;
  /** Operator bearer token; separate from user JWTs and never accepted on the MCP port. */
  adminToken: string;
  /** Operator-role DSN (DML on identity tables); the MCP ingress never sees this credential. */
  operatorDatabaseUrl: string;
  issuer: string;
  audience: string;
  /** Private key matching the hosted server's verification key; used to mint pilot user tokens. */
  tokenPrivateKey: CryptoKey;
  tokenAlgorithm: "ES256" | "RS256" | "EdDSA";
  bind?: string;
  /** Number of hosted-enabled tools, shown in the panel header. */
  hostedEnabledTools?: number;
  /** Live usage counters from the hosted server (in-memory, since server start). */
  usageSnapshot: () => UsageSnapshot;
  /** Opt-in sliding-window throttle for the whole admin surface (ADR-0006). */
  rateLimit?: AdminRateLimit;
};

const MAX_BODY_BYTES = 64 * 1024;
const DEFAULT_PERMISSIONS = [
  "memory:read",
  "memory:write",
  "search:read",
  "content:read",
  "knowledge:read",
  "knowledge:write",
  "status:read",
];
const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/;
const TOKEN_TTL_DAYS_MAX = 30;

function secretEqual(a: string, b: string): boolean {
  const da = createHash("sha256").update(a).digest();
  const db = createHash("sha256").update(b).digest();
  return timingSafeEqual(da, db);
}
function validName(value: unknown): value is string {
  return typeof value === "string" && NAME_PATTERN.test(value);
}
const BASE_SECURITY_HEADERS: Record<string, string> = {
  "cache-control": "no-store",
  "x-frame-options": "DENY",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
};

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  if (response.writableEnded || response.destroyed) return;
  response.writeHead(status, {
    ...BASE_SECURITY_HEADERS,
    "content-type": "application/json",
    "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
  });
  response.end(JSON.stringify(body));
}
function fail(response: ServerResponse, status: number, error: string): void {
  sendJson(response, status, { error });
}
function isJsonContentType(header: string | undefined): boolean {
  if (typeof header !== "string") return false;
  const mediaType = header.split(";")[0]?.trim().toLowerCase();
  return mediaType === "application/json";
}
function isSafeAdminPostOrigin(request: IncomingMessage): boolean {
  const secFetchSite = request.headers["sec-fetch-site"];
  if (typeof secFetchSite === "string" && secFetchSite !== "same-origin" && secFetchSite !== "none") {
    return false;
  }
  const origin = request.headers.origin;
  if (origin === undefined) return true;
  if (typeof origin !== "string") return false;
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    return typeof request.headers.host === "string" && parsed.host === request.headers.host;
  } catch {
    return false;
  }
}
/**
 * Append-only structured audit trail on stderr. Token minting is a read-only
 * operation, so the DB audit triggers never see it; every mint (success and
 * denial) and every admin auth failure must leave a forensic record here.
 */
function audit(event: string, fields: Record<string, unknown>): void {
  console.error(JSON.stringify({ timestamp: new Date().toISOString(), event, ...fields }));
}

export type ProvisioningServer = {
  server: Server;
  port: number;
  close(): Promise<void>;
};

export async function startProvisioningServer(options: ProvisioningOptions): Promise<ProvisioningServer> {
  const pool = new Pool({ connectionString: options.operatorDatabaseUrl, connectionTimeoutMillis: 2000 });
  pool.on("error", () => {});
  const limiter = options.rateLimit ? new AdminRateLimiter(options.rateLimit) : null;

  const handler = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    // Throttle before token auth so repeated guesses never reach the timing-safe
    // compare. Keyed by the socket peer address only; proxy headers are not trusted.
    if (limiter && !limiter.check(request.socket.remoteAddress ?? "unknown")) {
      fail(response, 429, "rate_exceeded");
      return;
    }

    const path = (request.url ?? "").split("?")[0];
    const peer = request.socket.remoteAddress ?? "unknown";

    // Serve the static operator panel HTML shell without requiring a top-level
    // Authorization header so browsers can render the #login screen; all data
    // and mutation APIs below remain strictly Bearer-authenticated.
    if (request.method === "GET" && path === "/admin/panel") {
      if (response.writableEnded || response.destroyed) return;
      const nonce = randomBytes(16).toString("base64");
      response.writeHead(200, {
        ...BASE_SECURITY_HEADERS,
        "content-type": "text/html; charset=utf-8",
        "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
      });
      response.end(
        panelHtml({
          audience: options.audience,
          issuer: options.issuer,
          hostedEnabledTools: options.hostedEnabledTools ?? 0,
          nonce,
        }),
      );
      return;
    }

    const header = request.headers.authorization ?? "";
    const authorized =
      typeof header === "string" &&
      header.startsWith("Bearer ") &&
      secretEqual(header.slice("Bearer ".length), options.adminToken);
    if (!authorized) {
      audit("admin_auth_failure", { peer, method: request.method, path });
      fail(response, 401, "unauthenticated");
      return;
    }

    try {
      if (request.method === "GET" && path === "/admin/usage") {
        sendJson(response, 200, options.usageSnapshot());
        return;
      }

      if (request.method === "GET" && path === "/admin/workspaces") {
        const workspaces = (
          await pool.query(
            "SELECT workspace_id, tenant_id, disabled_at FROM mcp_identity.workspaces ORDER BY workspace_id",
          )
        ).rows;
        const memberships = (
          await pool.query(
            "SELECT issuer, principal_id, workspace_id, permissions, revoked_at FROM mcp_identity.workspace_memberships ORDER BY principal_id",
          )
        ).rows;
        sendJson(response, 200, { workspaces, memberships });
        return;
      }

      if (request.method !== "POST") {
        fail(response, 405, "method_not_allowed");
        return;
      }

      if (!isJsonContentType(request.headers["content-type"])) {
        fail(response, 415, "unsupported_media_type");
        return;
      }
      if (!isSafeAdminPostOrigin(request)) {
        fail(response, 403, "forbidden");
        return;
      }

      const chunks: Buffer[] = [];
      let size = 0;
      const parsed: unknown = await new Promise((resolve, reject) => {
        request.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAX_BODY_BYTES) {
            reject(new Error("payload_too_large"));
            request.destroy();
            return;
          }
          chunks.push(chunk);
        });
        request.on("end", () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"));
          } catch {
            reject(new Error("invalid_json"));
          }
        });
        request.on("error", reject);
      });
      // `JSON.parse("null")` and arrays are valid JSON but not request objects;
      // destructuring them would throw a TypeError and surface as a 500.
      if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
        fail(response, 400, "invalid_body");
        return;
      }
      const body = parsed as Record<string, unknown>;

      if (path === "/admin/workspaces") {
        const { workspaceId, tenantId } = body as { workspaceId?: unknown; tenantId?: unknown };
        if (!validName(workspaceId) || (tenantId !== undefined && !validName(tenantId))) {
          fail(response, 400, "invalid_workspace_id");
          return;
        }
        const tenant = (tenantId as string) ?? (workspaceId as string);
        await pool.query(
          "INSERT INTO mcp_identity.workspaces(workspace_id,tenant_id) VALUES ($1,$2) ON CONFLICT (workspace_id) DO NOTHING",
          [workspaceId, tenant],
        );
        sendJson(response, 200, { ok: true, workspaceId, tenantId: tenant, created: true });
        return;
      }

      if (path === "/admin/memberships") {
        const { principalId, workspaceId, permissions } = body as Record<string, unknown>;
        if (!validName(principalId) || !validName(workspaceId)) {
          fail(response, 400, "invalid_membership_id");
          return;
        }
        // Fail closed on malformed shapes: silently substituting the full
        // default grant would escalate a mistyped least-privilege request.
        if (
          permissions !== undefined &&
          (!Array.isArray(permissions) || !permissions.every((p) => typeof p === "string"))
        ) {
          fail(response, 400, "invalid_permissions");
          return;
        }
        const perms = permissions === undefined ? DEFAULT_PERMISSIONS : (permissions as string[]);
        // Pre-check existence so a missing workspace is a clean 404 instead of
        // an FK violation surfacing as 500 internal_error.
        const workspace = await pool.query("SELECT 1 FROM mcp_identity.workspaces WHERE workspace_id=$1", [
          workspaceId,
        ]);
        if (workspace.rowCount !== 1) {
          fail(response, 404, "workspace_not_found");
          return;
        }
        await pool.query(
          "INSERT INTO mcp_identity.workspace_memberships(issuer,principal_id,workspace_id,permissions) VALUES ($1,$2,$3,$4) ON CONFLICT (issuer,principal_id,workspace_id) DO NOTHING",
          [options.issuer, principalId, workspaceId, perms],
        );
        sendJson(response, 200, { ok: true, principalId, workspaceId, permissions: perms });
        return;
      }

      if (path === "/admin/memberships/revoke") {
        const { principalId, workspaceId } = body as Record<string, unknown>;
        if (!validName(principalId) || !validName(workspaceId)) {
          fail(response, 400, "invalid_membership_id");
          return;
        }
        const result = await pool.query(
          "UPDATE mcp_identity.workspace_memberships SET revoked_at=now() WHERE issuer=$1 AND principal_id=$2 AND workspace_id=$3 AND revoked_at IS NULL",
          [options.issuer, principalId, workspaceId],
        );
        sendJson(
          response,
          result.rowCount === 1 ? 200 : 404,
          result.rowCount === 1 ? { ok: true, revoked: principalId } : { error: "membership_not_found" },
        );
        return;
      }

      if (path === "/admin/workspaces/disable") {
        const { workspaceId } = body as Record<string, unknown>;
        if (!validName(workspaceId)) {
          fail(response, 400, "invalid_workspace_id");
          return;
        }
        const result = await pool.query(
          "UPDATE mcp_identity.workspaces SET disabled_at=now() WHERE workspace_id=$1 AND disabled_at IS NULL",
          [workspaceId],
        );
        sendJson(
          response,
          result.rowCount === 1 ? 200 : 404,
          result.rowCount === 1 ? { ok: true, disabled: workspaceId } : { error: "workspace_not_found" },
        );
        return;
      }

      if (path === "/admin/tokens") {
        const { principalId, workspaceId, ttlDays } = body as Record<string, unknown>;
        if (!validName(principalId) || !validName(workspaceId)) {
          audit("admin_token_mint", {
            outcome: "denied",
            reason: "invalid_token_request",
            principalId,
            workspaceId,
            peer,
          });
          fail(response, 400, "invalid_token_request");
          return;
        }
        const days = ttlDays === undefined ? 7 : Number(ttlDays);
        if (!Number.isSafeInteger(days) || days < 1 || days > TOKEN_TTL_DAYS_MAX) {
          audit("admin_token_mint", {
            outcome: "denied",
            reason: "invalid_ttl",
            principalId,
            workspaceId,
            ttlDays,
            peer,
          });
          fail(response, 400, "invalid_ttl");
          return;
        }
        // Only currently-active members get tokens, and permissions come from
        // the membership row (never from the request).
        const membership = await pool.query(
          "SELECT m.permissions FROM mcp_identity.workspace_memberships m JOIN mcp_identity.workspaces w ON w.workspace_id = m.workspace_id WHERE m.issuer=$1 AND m.principal_id=$2 AND m.workspace_id=$3 AND m.revoked_at IS NULL AND w.disabled_at IS NULL",
          [options.issuer, principalId, workspaceId],
        );
        if (membership.rowCount !== 1) {
          audit("admin_token_mint", {
            outcome: "denied",
            reason: "membership_not_found",
            principalId,
            workspaceId,
            peer,
          });
          fail(response, 404, "membership_not_found");
          return;
        }
        const permissions = membership.rows[0].permissions as string[];
        const token = await new SignJWT({
          sub: principalId,
          iss: options.issuer,
          aud: options.audience,
          exp: Math.floor(Date.now() / 1000) + days * 86_400,
          scope: permissions.join(" "),
        })
          .setProtectedHeader({ alg: options.tokenAlgorithm, typ: "at+jwt" })
          .sign(options.tokenPrivateKey);
        audit("admin_token_mint", { outcome: "success", principalId, workspaceId, ttlDays: days, peer });
        sendJson(response, 200, {
          token,
          mcpEndpoint: options.audience,
          issuer: options.issuer,
          principalId,
          workspaceId,
          expiresInDays: days,
        });
        return;
      }

      fail(response, 404, "not_found");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message === "payload_too_large") {
        fail(response, 413, "payload_too_large");
        return;
      }
      if (message === "invalid_json") {
        fail(response, 400, "invalid_json");
        return;
      }
      if (message?.startsWith("duplicate key") || message?.includes("duplicate key")) {
        fail(response, 409, "already_exists");
        return;
      }
      fail(response, 500, "internal_error");
    }
  };

  const server = createServer((request, response) => {
    void handler(request, response);
  });
  await new Promise<void>((resolve) => server.listen(options.adminPort, options.bind ?? "127.0.0.1", resolve));
  const bound = server.address();
  const boundPort = bound && typeof bound === "object" ? bound.port : options.adminPort;
  return {
    server,
    port: boundPort,
    async close() {
      // Keep-alive sockets from operator clients must not hold the close open.
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await pool.end();
    },
  };
}
