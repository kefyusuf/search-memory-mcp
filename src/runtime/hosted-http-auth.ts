import type { IncomingMessage, ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import { getOAuthProtectedResourceMetadataUrl } from "@modelcontextprotocol/sdk/server/auth/router.js";
import { logEvent } from "../observability/logger.js";
import { JwtAuthorizationAdapter, type JwtAuthorizationOptions } from "./jwt-authorization.js";
import {
  assertRequestContext,
  InvocationError,
  PERMISSIONS,
  type Permission,
  type RequestContext,
} from "./request-context.js";

export type HostedProbeHandlers = {
  isReady: () => Promise<boolean>;
  metrics?: () => string;
};

export type HostedHttpAuthOptions = {
  authorization: JwtAuthorizationOptions;
  requestTimeoutMs: number;
  allowedOrigins: readonly string[];
  scopesSupported: readonly Permission[];
  onAuthorized: (request: IncomingMessage, response: ServerResponse, context: RequestContext) => Promise<void>;
  probes?: HostedProbeHandlers;
  /**
   * When true, the transport is stateless (no server-initiated SSE stream or session termination),
   * so GET and DELETE on the MCP resource endpoint return 405 Method Not Allowed per MCP Streamable HTTP spec.
   */
  stateless?: boolean;
};

const CORS_ALLOW_HEADERS = "Authorization, Content-Type, Accept, X-Workspace-Id, MCP-Protocol-Version, Mcp-Session-Id";
const CORS_EXPOSE_HEADERS = "Mcp-Session-Id, X-Request-Id";

/** Authentication ingress only. Bootstrap must explicitly supply a safe transport callback. */
export function createHostedHttpAuthHandler(options: HostedHttpAuthOptions) {
  const authorization = new JwtAuthorizationAdapter(options.authorization);
  const resource = new URL(options.authorization.audience);
  if (
    resource.href !== options.authorization.audience ||
    !Number.isSafeInteger(options.requestTimeoutMs) ||
    options.requestTimeoutMs <= 0 ||
    options.requestTimeoutMs > 2_147_483_647 ||
    !Array.isArray(options.allowedOrigins) ||
    !options.allowedOrigins.every(isSecureOrigin) ||
    !Array.isArray(options.scopesSupported) ||
    !options.scopesSupported.every((scope) => PERMISSIONS.includes(scope)) ||
    typeof options.onAuthorized !== "function"
  )
    throw new InvocationError("invalid_http_configuration");
  const origins = new Set(options.allowedOrigins);
  const timeoutMs = options.requestTimeoutMs;
  const onAuthorized = options.onAuthorized;
  const probes = options.probes;
  const stateless = options.stateless === true;
  const allowedMcpMethods: readonly string[] = stateless ? ["POST"] : ["POST", "GET", "DELETE"];
  const mcpAllowHeader = origins.size > 0 ? [...allowedMcpMethods, "OPTIONS"].join(", ") : allowedMcpMethods.join(", ");
  const metadataAllowHeader = origins.size > 0 ? "GET, HEAD, OPTIONS" : "GET, HEAD";
  const metadataUrl = getOAuthProtectedResourceMetadataUrl(resource);
  const metadataPath = new URL(metadataUrl).pathname;
  const metadata = JSON.stringify({
    resource: resource.href,
    authorization_servers: [options.authorization.issuer],
    bearer_methods_supported: ["header"],
    scopes_supported: [...new Set(options.scopesSupported)],
  });
  const challenge = `Bearer resource_metadata="${metadataUrl}"`;

  return async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const requestId = randomUUID();
    const baseHeaders = { "x-request-id": requestId };
    const fail = (status: number, code: string, headers: Record<string, string> = {}) =>
      reply(response, status, JSON.stringify({ error: code }), { ...baseHeaders, ...headers });

    // Exact origin-form routes: query/body credentials cannot replace the Authorization header.
    const path = request.url ?? "";
    if (path.includes("?") || path.includes("#") || !path.startsWith("/") || path.startsWith("//")) {
      fail(400, "invalid_request");
      return;
    }

    // Health, readiness, and loopback-only metrics probes must work with Pod-IP Host headers.
    if (probes && path === "/healthz") {
      if (request.method !== "GET" && request.method !== "HEAD") {
        fail(405, "method_not_allowed", { allow: "GET, HEAD" });
        return;
      }
      reply(response, 200, request.method === "HEAD" ? "" : JSON.stringify({ status: "ok" }), baseHeaders);
      return;
    }
    if (probes && path === "/readyz") {
      if (request.method !== "GET" && request.method !== "HEAD") {
        fail(405, "method_not_allowed", { allow: "GET, HEAD" });
        return;
      }
      let ready = false;
      try {
        ready = await probes.isReady();
      } catch (error) {
        logEvent("error", "readiness_probe_error", { requestId, error });
        ready = false;
      }
      reply(
        response,
        ready ? 200 : 503,
        request.method === "HEAD" ? "" : JSON.stringify({ status: ready ? "ready" : "not_ready" }),
        baseHeaders,
      );
      return;
    }
    if (probes?.metrics && path === "/metrics") {
      if (!isLoopbackPeer(request.socket.remoteAddress)) {
        fail(403, "forbidden");
        return;
      }
      if (request.method !== "GET" && request.method !== "HEAD") {
        fail(405, "method_not_allowed", { allow: "GET, HEAD" });
        return;
      }
      reply(response, 200, request.method === "HEAD" ? "" : probes.metrics(), {
        ...baseHeaders,
        "content-type": "text/plain; version=0.0.4; charset=utf-8",
      });
      return;
    }

    // Proxy headers never select trusted URLs. The proxy must preserve the configured resource Host.
    if (
      headerCount(request, "host") !== 1 ||
      request.headers.host !== resource.host ||
      headerCount(request, "origin") > 1 ||
      (request.headers.origin !== undefined && !origins.has(request.headers.origin))
    ) {
      fail(403, "forbidden");
      return;
    }
    const allowedOrigin =
      typeof request.headers.origin === "string" && origins.has(request.headers.origin)
        ? request.headers.origin
        : undefined;
    const corsHeaders: Record<string, string> = allowedOrigin
      ? {
          "access-control-allow-origin": allowedOrigin,
          vary: "Origin",
          "access-control-expose-headers": CORS_EXPOSE_HEADERS,
        }
      : {};
    const failWithCors = (status: number, code: string, headers: Record<string, string> = {}) =>
      fail(status, code, { ...corsHeaders, ...headers });

    if (path === metadataPath) {
      if (request.method === "OPTIONS" && allowedOrigin) {
        replyNoContent(response, {
          ...baseHeaders,
          ...corsHeaders,
          "access-control-allow-methods": metadataAllowHeader,
          "access-control-allow-headers": "Accept",
          "access-control-max-age": "600",
        });
        return;
      }
      if (request.method !== "GET" && request.method !== "HEAD") {
        failWithCors(405, "method_not_allowed", { allow: metadataAllowHeader });
        return;
      }
      reply(response, 200, request.method === "HEAD" ? "" : metadata, { ...baseHeaders, ...corsHeaders });
      return;
    }
    if (path !== resource.pathname) {
      failWithCors(404, "not_found");
      return;
    }
    if (request.method === "OPTIONS" && allowedOrigin) {
      replyNoContent(response, {
        ...baseHeaders,
        ...corsHeaders,
        "access-control-allow-methods": mcpAllowHeader,
        "access-control-allow-headers": CORS_ALLOW_HEADERS,
        "access-control-max-age": "600",
      });
      return;
    }
    if (!allowedMcpMethods.includes(request.method ?? "")) {
      failWithCors(405, "method_not_allowed", { allow: mcpAllowHeader });
      return;
    }
    if (headerCount(request, "authorization") !== 1 || !request.headers.authorization) {
      failWithCors(401, "unauthenticated", { "www-authenticate": challenge });
      return;
    }
    const workspace = request.headers["x-workspace-id"];
    if (
      headerCount(request, "x-workspace-id") !== 1 ||
      typeof workspace !== "string" ||
      !workspace.trim() ||
      workspace.length > 256
    ) {
      failWithCors(400, "invalid_request");
      return;
    }

    const controller = new AbortController();
    const cancel = () => controller.abort();
    const cleanup = () => {
      clearTimeout(timer);
      request.off("aborted", cancel);
      response.off("close", disconnected);
      response.off("finish", cleanup);
    };
    const disconnected = () => {
      cancel();
      cleanup();
    };
    request.once("aborted", cancel);
    response.once("close", disconnected);
    response.once("finish", cleanup);
    const deadlineAt = Date.now() + timeoutMs;
    const timer = setTimeout(() => {
      controller.abort();
      failWithCors(504, "deadline_exceeded");
      if (!request.destroyed) request.destroy();
    }, timeoutMs);
    timer.unref();
    try {
      const context = await authorization.authenticate(request.headers.authorization, {
        workspaceId: workspace,
        requestId,
        deadlineAt,
        signal: controller.signal,
      });
      assertRequestContext(context);
      if (!response.headersSent) {
        response.setHeader("x-request-id", requestId);
        response.setHeader("x-content-type-options", "nosniff");
        if (allowedOrigin) {
          response.setHeader("access-control-allow-origin", allowedOrigin);
          response.setHeader("vary", "Origin");
          response.setHeader("access-control-expose-headers", CORS_EXPOSE_HEADERS);
        }
      }
      if (!response.destroyed && !response.writableEnded) await onAuthorized(request, response, context);
    } catch (error) {
      const code = error instanceof InvocationError ? error.code : "internal_error";
      const status =
        code === "unauthenticated"
          ? 401
          : code === "forbidden"
            ? 403
            : code === "authorization_unavailable"
              ? 503
              : code === "deadline_exceeded"
                ? 504
                : code === "cancelled"
                  ? 408
                  : code === "invalid_context"
                    ? 400
                    : 500;
      if (status >= 500) {
        logEvent("error", "hosted_http_error", { requestId, status, errorCode: code, error });
      }
      failWithCors(
        status,
        status === 500 ? "internal_error" : code,
        status === 401 ? { "www-authenticate": challenge } : {},
      );
    } finally {
      // SDK streaming handlers can return while the response is still open.
      if (response.destroyed || response.writableEnded) cleanup();
    }
  };
}

function headerCount(request: IncomingMessage, name: string): number {
  let count = 0;
  for (let index = 0; index < request.rawHeaders.length; index += 2) {
    if (request.rawHeaders[index].toLowerCase() === name) count++;
  }
  return count;
}

function reply(response: ServerResponse, status: number, body: string, headers: Record<string, string> = {}): void {
  if (response.destroyed || response.writableEnded) return;
  // A partially streamed response cannot be rewritten as an authentication error.
  if (response.headersSent) {
    response.destroy();
    return;
  }
  response
    .writeHead(status, {
      "content-type": "application/json",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      ...headers,
    })
    .end(body);
}

function replyNoContent(response: ServerResponse, headers: Record<string, string> = {}): void {
  if (response.destroyed || response.writableEnded || response.headersSent) return;
  response
    .writeHead(204, {
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      ...headers,
    })
    .end();
}

function isLoopbackPeer(address: string | undefined): boolean {
  return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
}

function isSecureOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.origin === value;
  } catch {
    return false;
  }
}
