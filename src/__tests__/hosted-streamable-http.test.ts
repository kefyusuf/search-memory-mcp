import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { generateKeyPair, SignJWT } from "jose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHostedHttpAuthHandler } from "../runtime/hosted-http-auth.js";

const ISSUER = "https://idp.example.com";
const AUDIENCE = "https://mcp.example.com/team/mcp";
const ALLOWED_ORIGIN = "https://app.example.com";

describe("hosted stateless Streamable HTTP, CORS, and nosniff (#193)", () => {
  let server: Server;
  let port: number;
  let validToken: string;
  let onAuthorizedCalls = 0;

  beforeAll(async () => {
    const { privateKey, publicKey } = await generateKeyPair("ES256");
    validToken = await new SignJWT({ sub: "user-1", scope: "memory:read" })
      .setProtectedHeader({ alg: "ES256", typ: "at+jwt" })
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(privateKey);

    const handler = createHostedHttpAuthHandler({
      authorization: {
        issuer: ISSUER,
        audience: AUDIENCE,
        algorithm: "ES256",
        verificationKey: publicKey,
        resolveMembership: async () => ({
          principalId: "user-1",
          tenantId: "tenant-1",
          workspaceId: "ws-1",
          permissions: ["memory:read"],
        }),
      },
      requestTimeoutMs: 5_000,
      allowedOrigins: [ALLOWED_ORIGIN],
      scopesSupported: ["memory:read"],
      stateless: true,
      probes: {
        isReady: async () => true,
      },
      onAuthorized: async (_req, res) => {
        onAuthorizedCalls++;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { ok: true } }));
      },
    });

    server = createServer((req, res) => {
      void handler(req, res);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    port = (server.address() as AddressInfo).port;
  });

  afterAll(async () => {
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  async function send(
    path: string,
    init: { method?: string; headers?: Record<string, string>; body?: string } = {},
  ): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: string }> {
    const { request } = await import("node:http");
    return new Promise((resolve, reject) => {
      const req = request(
        {
          host: "127.0.0.1",
          port,
          path,
          method: init.method ?? "GET",
          headers: { host: "mcp.example.com", ...init.headers },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk: Buffer) => chunks.push(chunk));
          res.on("end", () =>
            resolve({
              status: res.statusCode ?? 0,
              headers: res.headers,
              body: Buffer.concat(chunks).toString("utf8"),
            }),
          );
        },
      );
      req.on("error", reject);
      if (init.body) req.write(init.body);
      req.end();
    });
  }

  it("returns 405 Method Not Allowed with Allow header for GET and DELETE in stateless mode", async () => {
    const before = onAuthorizedCalls;
    const getRes = await send("/team/mcp", {
      method: "GET",
      headers: { authorization: `Bearer ${validToken}`, "x-workspace-id": "ws-1" },
    });
    expect(getRes.status).toBe(405);
    expect(getRes.headers.allow).toContain("POST");
    expect(getRes.headers.allow).not.toContain("GET");
    expect(getRes.headers.allow).not.toContain("DELETE");
    expect(getRes.headers["x-content-type-options"]).toBe("nosniff");

    const deleteRes = await send("/team/mcp", {
      method: "DELETE",
      headers: { authorization: `Bearer ${validToken}`, "x-workspace-id": "ws-1" },
    });
    expect(deleteRes.status).toBe(405);
    expect(deleteRes.headers.allow).toContain("POST");
    expect(deleteRes.headers["x-content-type-options"]).toBe("nosniff");
    expect(onAuthorizedCalls).toBe(before);
  });

  it("handles CORS OPTIONS preflight for allowed origins and rejects disallowed origins", async () => {
    const okPreflight = await send("/team/mcp", {
      method: "OPTIONS",
      headers: {
        origin: ALLOWED_ORIGIN,
        "access-control-request-method": "POST",
        "access-control-request-headers": "authorization, content-type, x-workspace-id",
      },
    });
    expect(okPreflight.status).toBe(204);
    expect(okPreflight.headers["access-control-allow-origin"]).toBe(ALLOWED_ORIGIN);
    expect(okPreflight.headers.vary).toContain("Origin");
    expect(okPreflight.headers["access-control-allow-methods"]).toContain("POST");
    expect(okPreflight.headers["access-control-allow-headers"]).toContain("Authorization");
    expect(okPreflight.headers["access-control-allow-headers"]).toContain("X-Workspace-Id");
    expect(okPreflight.headers["access-control-expose-headers"]).toContain("Mcp-Session-Id");
    expect(okPreflight.headers["x-content-type-options"]).toBe("nosniff");

    const badPreflight = await send("/team/mcp", {
      method: "OPTIONS",
      headers: { origin: "https://evil.example.com" },
    });
    expect(badPreflight.status).toBe(403);
    expect(badPreflight.headers["access-control-allow-origin"]).toBeUndefined();
    expect(badPreflight.headers["x-content-type-options"]).toBe("nosniff");
  });

  it("sets CORS headers and X-Content-Type-Options: nosniff on authorized POST and metadata responses", async () => {
    const postRes = await send("/team/mcp", {
      method: "POST",
      headers: {
        origin: ALLOWED_ORIGIN,
        authorization: `Bearer ${validToken}`,
        "x-workspace-id": "ws-1",
        "content-type": "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(postRes.status).toBe(200);
    expect(postRes.headers["access-control-allow-origin"]).toBe(ALLOWED_ORIGIN);
    expect(postRes.headers.vary).toContain("Origin");
    expect(postRes.headers["access-control-expose-headers"]).toContain("Mcp-Session-Id");
    expect(postRes.headers["access-control-expose-headers"]).toContain("X-Request-Id");
    expect(postRes.headers["x-content-type-options"]).toBe("nosniff");

    const metaRes = await send("/.well-known/oauth-protected-resource/team/mcp", {
      method: "GET",
      headers: { origin: ALLOWED_ORIGIN },
    });
    expect(metaRes.status).toBe(200);
    expect(metaRes.headers["access-control-allow-origin"]).toBe(ALLOWED_ORIGIN);
    expect(metaRes.headers.vary).toContain("Origin");
    expect(metaRes.headers["x-content-type-options"]).toBe("nosniff");
  });

  it("includes X-Content-Type-Options: nosniff on probes and error responses", async () => {
    const healthRes = await send("/healthz", { method: "GET" });
    expect(healthRes.status).toBe(200);
    expect(healthRes.headers["x-content-type-options"]).toBe("nosniff");

    const unauthRes = await send("/team/mcp", { method: "POST" });
    expect(unauthRes.status).toBe(401);
    expect(unauthRes.headers["x-content-type-options"]).toBe("nosniff");
  });
});
