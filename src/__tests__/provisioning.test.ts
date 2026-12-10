import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { generateKeyPair } from "jose";

// Mock pg at the driver boundary; the provisioning HTTP API is the seam under test.
const { queryMock } = vi.hoisted(() => ({ queryMock: vi.fn() }));
vi.mock("pg", () => ({
  Pool: class {
    on() {}
    query(...args: unknown[]) {
      return queryMock(...args);
    }
    async end() {}
  },
}));

import { startProvisioningServer, type ProvisioningServer } from "../hosted/provisioning.js";

const ADMIN_TOKEN = "f3a9c1d7e5b2846091cfad37e0b5d2c8a4e6f190b3d7c2e5f8a1b4d6c9e0f3a7";

let server: ProvisioningServer;

function mockDb({ workspaceExists = true, membershipExists = true } = {}) {
  queryMock.mockImplementation(async (sql: string) => {
    if (sql.startsWith("SELECT 1 FROM mcp_identity.workspaces")) {
      return { rowCount: workspaceExists ? 1 : 0, rows: [] };
    }
    if (sql.startsWith("INSERT INTO mcp_identity.workspace_memberships")) {
      return { rowCount: 1, rows: [] };
    }
    if (sql.startsWith("INSERT INTO mcp_identity.workspaces")) {
      return { rowCount: 1, rows: [] };
    }
    if (sql.startsWith("SELECT m.permissions")) {
      return membershipExists ? { rowCount: 1, rows: [{ permissions: ["memory:read"] }] } : { rowCount: 0, rows: [] };
    }
    return { rowCount: 0, rows: [] };
  });
}

async function call(method: string, path: string, body?: unknown, token: string = ADMIN_TOKEN) {
  const response = await fetch(`http://127.0.0.1:${server.port}${path}`, {
    method,
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, json: (await response.json().catch(() => null)) as Record<string, unknown> | null };
}

beforeEach(async () => {
  queryMock.mockReset();
  mockDb();
  const pair = await generateKeyPair("ES256");
  server = await startProvisioningServer({
    adminPort: 0,
    adminToken: ADMIN_TOKEN,
    operatorDatabaseUrl: "postgres://operator@127.0.0.1/fake",
    issuer: "https://issuer.test",
    audience: "https://mcp.test",
    tokenPrivateKey: pair.privateKey,
    tokenAlgorithm: "ES256",
    usageSnapshot: () => ({ since: new Date().toISOString(), totals: { calls: 0, errors: 0 }, scopes: [] }),
  });
});

afterEach(async () => {
  await server?.close();
  vi.restoreAllMocks();
});

describe("POST /admin/memberships permissions validation", () => {
  it.each([["memory:read"], [null], [["memory:read", 42]]])(
    "rejects malformed permissions %j with 400 instead of granting the full default",
    async (permissions) => {
      const result = await call("POST", "/admin/memberships", {
        principalId: "p1",
        workspaceId: "w1",
        permissions,
      });
      expect(result.status).toBe(400);
      expect(result.json?.error).toBe("invalid_permissions");
      const inserts = queryMock.mock.calls.filter(([sql]) => String(sql).startsWith("INSERT"));
      expect(inserts).toHaveLength(0);
    },
  );

  it("defaults permissions only when the field is omitted", async () => {
    const result = await call("POST", "/admin/memberships", { principalId: "p1", workspaceId: "w1" });
    expect(result.status).toBe(200);
    expect(result.json?.permissions).toEqual([
      "memory:read",
      "memory:write",
      "search:read",
      "content:read",
      "knowledge:read",
      "knowledge:write",
      "status:read",
    ]);
  });

  it("passes a well-formed restricted grant through unchanged", async () => {
    const result = await call("POST", "/admin/memberships", {
      principalId: "p1",
      workspaceId: "w1",
      permissions: ["memory:read"],
    });
    expect(result.status).toBe(200);
    expect(result.json?.permissions).toEqual(["memory:read"]);
  });
});

describe("admin input validation", () => {
  it.each(["/admin/memberships", "/admin/workspaces", "/admin/tokens"])(
    "rejects a null JSON body on %s with 400 instead of 500",
    async (path) => {
      const result = await call("POST", path, null);
      expect(result.status).toBe(400);
      expect(result.json?.error).toBe("invalid_body");
    },
  );

  it("rejects a membership grant for a non-existent workspace with 404 and no insert", async () => {
    mockDb({ workspaceExists: false });
    const result = await call("POST", "/admin/memberships", { principalId: "p1", workspaceId: "missing" });
    expect(result.status).toBe(404);
    expect(result.json?.error).toBe("workspace_not_found");
    const inserts = queryMock.mock.calls.filter(([sql]) => String(sql).startsWith("INSERT"));
    expect(inserts).toHaveLength(0);
  });
});

describe("admin audit trail", () => {
  function auditLines(spy: { mock: { calls: unknown[][] } }): Array<Record<string, unknown>> {
    return spy.mock.calls
      .map(([line]) => {
        try {
          return JSON.parse(String(line)) as Record<string, unknown>;
        } catch {
          return null;
        }
      })
      .filter((entry): entry is Record<string, unknown> => entry !== null && typeof entry === "object");
  }

  it("records a structured audit line for a successful mint", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await call("POST", "/admin/tokens", { principalId: "p1", workspaceId: "w1", ttlDays: 7 });
    expect(result.status).toBe(200);
    const mint = auditLines(spy).find((entry) => entry.event === "admin_token_mint");
    expect(mint).toMatchObject({ outcome: "success", principalId: "p1", workspaceId: "w1", ttlDays: 7 });
    expect(mint?.peer).toBeTruthy();
    expect(mint?.timestamp).toBeTruthy();
  });

  it("records a denied mint when the membership is missing", async () => {
    mockDb({ membershipExists: false });
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await call("POST", "/admin/tokens", { principalId: "p1", workspaceId: "w1" });
    expect(result.status).toBe(404);
    const mint = auditLines(spy).find((entry) => entry.event === "admin_token_mint");
    expect(mint).toMatchObject({
      outcome: "denied",
      reason: "membership_not_found",
      principalId: "p1",
      workspaceId: "w1",
    });
  });

  it("records a denied mint for an invalid ttl", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await call("POST", "/admin/tokens", { principalId: "p1", workspaceId: "w1", ttlDays: 99 });
    expect(result.status).toBe(400);
    const mint = auditLines(spy).find((entry) => entry.event === "admin_token_mint");
    expect(mint).toMatchObject({ outcome: "denied", reason: "invalid_ttl", principalId: "p1", workspaceId: "w1" });
  });

  it("records admin authentication failures", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await call("GET", "/admin/usage", undefined, "wrong-token");
    expect(result.status).toBe(401);
    const failure = auditLines(spy).find((entry) => entry.event === "admin_auth_failure");
    expect(failure?.peer).toBeTruthy();
    expect(failure?.timestamp).toBeTruthy();
  });
});

describe("issue #173: panel access flow, security headers, and CSRF defenses", () => {
  it("serves static /admin/panel without Bearer auth and emits strict nonce CSP + security headers", async () => {
    const response = await fetch(`http://127.0.0.1:${server.port}/admin/panel`);
    expect(response.status).toBe(200);
    const csp = response.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("base-uri 'none'");
    expect(csp).toContain("form-action 'none'");
    expect(csp).toContain("connect-src 'self'");
    expect(csp).not.toContain("unsafe-inline");
    const nonceMatch = /script-src 'nonce-([^']+)'/.exec(csp);
    expect(nonceMatch).not.toBeNull();
    const nonce = nonceMatch![1];
    expect(csp).toContain(`style-src 'nonce-${nonce}'`);
    expect(response.headers.get("x-frame-options")).toBe("DENY");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");

    const html = await response.text();
    expect(html).toContain(`<script nonce="${nonce}">`);
    expect(html).toContain(`<style nonce="${nonce}">`);

    // Data APIs remain strictly Bearer-authenticated and include security headers.
    const apiRes = await fetch(`http://127.0.0.1:${server.port}/admin/workspaces`);
    expect(apiRes.status).toBe(401);
    expect(apiRes.headers.get("x-frame-options")).toBe("DENY");
    expect(apiRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(apiRes.headers.get("referrer-policy")).toBe("no-referrer");
  });

  it("enforces Content-Type: application/json, safe Origin, and Sec-Fetch-Site on admin POST routes", async () => {
    const badCt = await fetch(`http://127.0.0.1:${server.port}/admin/workspaces`, {
      method: "POST",
      headers: { authorization: `Bearer ${ADMIN_TOKEN}`, "content-type": "text/plain" },
      body: JSON.stringify({ workspaceId: "ws-csrf" }),
    });
    expect(badCt.status).toBe(415);

    const crossOrigin = await fetch(`http://127.0.0.1:${server.port}/admin/workspaces`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${ADMIN_TOKEN}`,
        "content-type": "application/json",
        origin: "https://evil.example",
      },
      body: JSON.stringify({ workspaceId: "ws-csrf" }),
    });
    expect(crossOrigin.status).toBe(403);

    const crossSite = await fetch(`http://127.0.0.1:${server.port}/admin/workspaces`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${ADMIN_TOKEN}`,
        "content-type": "application/json",
        "sec-fetch-site": "cross-site",
      },
      body: JSON.stringify({ workspaceId: "ws-csrf" }),
    });
    expect(crossSite.status).toBe(403);

    // Same-origin JSON POST succeeds cleanly.
    const ok = await fetch(`http://127.0.0.1:${server.port}/admin/workspaces`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${ADMIN_TOKEN}`,
        "content-type": "application/json; charset=utf-8",
        origin: `http://127.0.0.1:${server.port}`,
        "sec-fetch-site": "same-origin",
      },
      body: JSON.stringify({ workspaceId: "ws-ok" }),
    });
    expect(ok.status).toBe(200);
  });
});
