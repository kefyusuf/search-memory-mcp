import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer, request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateKeyPair } from "jose";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolvePort } from "../hosted/config.js";
import { createHostedHttpAuthHandler } from "../runtime/hosted-http-auth.js";
import { resolveCacheDbPath } from "../runtime/db-path.js";
import { drainHttpServer } from "../runtime/graceful-close.js";
import { InMemoryInvocationAdmission } from "../runtime/invocation-admission.js";
import { createHostedRequestContext } from "../runtime/request-context.js";
import { logEvent, redactUrl } from "../observability/logger.js";
import { MetricsRegistry } from "../observability/metrics.js";

function httpGet(
  port: number,
  path: string,
  headers: Record<string, string> = {},
): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: "127.0.0.1", port, path, method: "GET", headers }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => {
        body += chunk;
      });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    req.on("error", reject);
    req.end();
  });
}

describe("#179 graceful shutdown, probes, structured logging, and metrics", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it("redacts URL query strings, fragments, and userinfo and emits structured JSON logs to stderr", () => {
    expect(redactUrl("https://user:secret@example.com/path/page?token=abc&q=hello#frag")).toBe(
      "https://example.com/path/page",
    );
    expect(redactUrl("not a url")).toBe("[invalid-url]");

    const lines: string[] = [];
    vi.spyOn(process.stderr, "write").mockImplementation(((chunk: string | Uint8Array) => {
      lines.push(String(chunk));
      return true;
    }) as typeof process.stderr.write);

    logEvent("info", "tool_call", {
      requestId: "req-1",
      tenantId: "t1",
      workspaceId: "w1",
      tool: "web_search",
      durationMs: 42,
    });

    expect(lines).toHaveLength(1);
    const parsed = JSON.parse(lines[0]) as Record<string, unknown>;
    expect(parsed).toMatchObject({
      level: "info",
      event: "tool_call",
      requestId: "req-1",
      tenantId: "t1",
      workspaceId: "w1",
      tool: "web_search",
      durationMs: 42,
    });
    expect(typeof parsed.timestamp).toBe("string");
  });

  it("renders Prometheus text format metrics including latency histogram, errors, admission, queue, and pool gauges", () => {
    const registry = new MetricsRegistry({
      admissionSnapshot: () => ({ activeGlobal: 2, limitGlobal: 10 }),
      embeddingQueueDepth: () => 5,
      postgresPoolStats: () => ({ total: 4, idle: 3, waiting: 0 }),
    });
    registry.observeToolCall("web_search", "ok", 125);
    registry.observeToolCall("fetch_content", "error", 50, "forbidden");

    const text = registry.renderPrometheus();
    registry.close();

    expect(text).toContain('mcp_tool_requests_total{tool="web_search",outcome="ok",error_code="none"} 1');
    expect(text).toContain('mcp_tool_requests_total{tool="fetch_content",outcome="error",error_code="forbidden"} 1');
    expect(text).toContain("mcp_tool_request_duration_seconds_bucket");
    expect(text).toContain("mcp_tool_request_duration_seconds_count 2");
    expect(text).toContain("mcp_admission_active_global 2");
    expect(text).toContain("mcp_admission_limit_global 10");
    expect(text).toContain("mcp_embedding_queue_depth 5");
    expect(text).toContain("mcp_postgres_pool_total 4");
    expect(text).toContain("mcp_event_loop_lag_seconds");
  });

  it("drains active HTTP requests on graceful shutdown instead of severing them immediately", async () => {
    let releaseRequest!: () => void;
    const server = createServer((_req, res) => {
      new Promise<void>((resolve) => {
        releaseRequest = resolve;
      }).then(() => {
        res.writeHead(200, { "content-type": "text/plain" }).end("drained-ok");
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port;

    const inflight = httpGet(port, "/");
    await new Promise((resolve) => setTimeout(resolve, 25));

    const draining = drainHttpServer(server, 2_000);
    // Request should still complete cleanly while server is draining!
    releaseRequest();
    const res = await inflight;
    await draining;

    expect(res.status).toBe(200);
    expect(res.body).toBe("drained-ok");
  });

  it("exposes /healthz, /readyz, /metrics and returns X-Request-Id on hosted HTTP handler", async () => {
    const { publicKey } = await generateKeyPair("ES256");
    let ready = true;
    const registry = new MetricsRegistry();
    const handler = createHostedHttpAuthHandler({
      authorization: {
        issuer: "https://issuer.example",
        audience: "https://mcp.example/mcp",
        algorithm: "ES256",
        verificationKey: publicKey,
        resolveMembership: async () => null,
      },
      allowedOrigins: ["https://app.example"],
      scopesSupported: ["memory:read"],
      requestTimeoutMs: 5_000,
      onAuthorized: async (_req, res) => {
        res.writeHead(200).end("ok");
      },
      probes: {
        isReady: async () => ready,
        metrics: () => registry.renderPrometheus(),
      },
    });
    const server = createServer((req, res) => {
      void handler(req, res);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port;

    try {
      // Pod-IP Host header must succeed on /healthz and /readyz!
      const health = await httpGet(port, "/healthz", { host: "10.0.0.5:8080" });
      expect(health.status).toBe(200);
      expect(JSON.parse(health.body)).toEqual({ status: "ok" });
      expect(typeof health.headers["x-request-id"]).toBe("string");

      const readyOk = await httpGet(port, "/readyz", { host: "10.0.0.5:8080" });
      expect(readyOk.status).toBe(200);
      expect(JSON.parse(readyOk.body)).toEqual({ status: "ready" });

      ready = false;
      const readyFail = await httpGet(port, "/readyz", { host: "10.0.0.5:8080" });
      expect(readyFail.status).toBe(503);
      expect(JSON.parse(readyFail.body)).toEqual({ status: "not_ready" });

      const metrics = await httpGet(port, "/metrics", { host: "127.0.0.1:8080" });
      expect(metrics.status).toBe(200);
      expect(metrics.body).toContain("mcp_process_uptime_seconds");
    } finally {
      registry.close();
      await drainHttpServer(server, 1_000);
    }
  });

  it("validates hosted ports and creates parent directories for explicit CACHE_DB_PATH", () => {
    expect(resolvePort("8080", "HOSTED_HTTP_PORT")).toBe(8080);
    expect(resolvePort(undefined, "HOSTED_HTTP_PORT", { defaultPort: 8080 })).toBe(8080);
    expect(resolvePort("0", "HOSTED_HTTP_PORT", { allowZero: true })).toBe(0);
    expect(() => resolvePort("not-a-port", "HOSTED_HTTP_PORT")).toThrow(/HOSTED_HTTP_PORT/);
    expect(() => resolvePort("70000", "HOSTED_HTTP_PORT")).toThrow(/HOSTED_HTTP_PORT/);
    expect(() => resolvePort("-1", "HOSTED_HTTP_PORT")).toThrow(/HOSTED_HTTP_PORT/);

    const base = mkdtempSync(join(tmpdir(), "db-path-179-"));
    try {
      const nested = join(base, "a", "b", "cache.db");
      const resolved = resolveCacheDbPath({ envPath: nested });
      expect(resolved).toBe(nested);
      expect(existsSync(join(base, "a", "b"))).toBe(true);
      expect(resolveCacheDbPath({ envPath: ":memory:" })).toBe(":memory:");
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  it("exposes live admission utilization snapshot for metrics", () => {
    const admission = new InMemoryInvocationAdmission({ global: 5, tenant: 3, workspace: 2, principal: 2 });
    const ctx = createHostedRequestContext({
      authorization: {
        subject: "alice",
        audiences: ["https://mcp.example/mcp"],
        expiresAt: Date.now() + 60_000,
        scopes: ["memory:read"],
      },
      membership: {
        principalId: "alice",
        tenantId: "t1",
        workspaceId: "w1",
        permissions: ["memory:read"],
      },
      expectedAudience: "https://mcp.example/mcp",
      requestId: "r1",
      deadlineAt: Date.now() + 30_000,
      signal: new AbortController().signal,
    });
    expect(admission.getSnapshot()).toEqual({ activeGlobal: 0, limitGlobal: 5 });
    const release = admission.acquire(ctx);
    expect(admission.getSnapshot()).toEqual({ activeGlobal: 1, limitGlobal: 5 });
    release();
    expect(admission.getSnapshot()).toEqual({ activeGlobal: 0, limitGlobal: 5 });
  });
});
