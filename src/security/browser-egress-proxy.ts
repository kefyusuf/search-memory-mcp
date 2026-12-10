import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { lookup as systemLookup } from "node:dns";
import {
  createServer,
  request as httpRequest,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { connect as connectSocket, isIP, type Socket } from "node:net";
import type { Duplex } from "node:stream";
import { createGuardedLookup, isPublicConnectionAddress } from "./guarded-lookup.js";
import { validatePublicHttpUrl } from "../ssrf.js";
import type { Browser, BrowserContext } from "playwright";

const TIMEOUT_MS = 15_000;
const DEFAULT_MAX_PROXY_CONNECTIONS = 64;
const DEFAULT_MAX_CONNECTIONS_PER_HOST = 16;
const DEFAULT_MAX_TUNNEL_LIFETIME_MS = 60_000;
const DEFAULT_MAX_TRANSFER_BYTES = 25 * 1024 * 1024;
const DEFAULT_ALLOWED_CONNECT_PORTS: ReadonlySet<number> = new Set([80, 443]);

export type ProxyCredentials = Readonly<{
  username: string;
  password: string;
}>;

export type BrowserEgressProxyOptions = {
  /** Allowlisted destination ports for HTTPS CONNECT tunnels (default: 80, 443). */
  allowedConnectPorts?: ReadonlySet<number>;
  /** Require per-launch Proxy-Authorization on every HTTP and CONNECT request. */
  requireAuth?: boolean;
  /** Explicit credentials to enforce when requireAuth is true (random if omitted). */
  credentials?: ProxyCredentials;
  /** Maximum total simultaneous proxy sockets across all targets (default: 64). */
  maxConnections?: number;
  /** Maximum simultaneous outbound connections to any single target host (default: 16). */
  maxConnectionsPerHost?: number;
  /** Hard lifetime cap in ms for any single CONNECT tunnel or HTTP request (default: 60s). */
  maxTunnelLifetimeMs?: number;
  /** Maximum response/tunnel bytes relayed for a single request or CONNECT tunnel (default: 25 MiB). */
  maxTransferBytes?: number;
};

/**
 * Local-only Chromium egress gate. This is NOT a general-purpose HTTP proxy.
 * Every outbound TCP connection, including HTTPS CONNECT, receives the guarded
 * Node lookup. Direct IP literals are checked separately (lookup is skipped).
 */
export interface BrowserEgressProxy {
  url: string;
  credentials?: ProxyCredentials;
  close(): Promise<void>;
}

/**
 * Start an authenticated egress proxy BEFORE creating a browser context.
 * No direct-network fallback: any proxy startup/context setup error propagates
 * to ContentFetcher. The caller owns both resources and must close context before proxy.
 */
export async function openGuardedBrowserContext(
  browser: Pick<Browser, "newContext">,
  options: { userAgent?: string; proxyOptions?: BrowserEgressProxyOptions } = {},
): Promise<{ context: BrowserContext; proxy: BrowserEgressProxy }> {
  const proxy = await startBrowserEgressProxy(systemLookup, {
    requireAuth: true,
    ...options.proxyOptions,
  });
  try {
    const context = await browser.newContext({
      ...(options.userAgent ? { userAgent: options.userAgent } : {}),
      proxy: {
        server: proxy.url,
        bypass: "<-loopback>",
        ...(proxy.credentials ? { username: proxy.credentials.username, password: proxy.credentials.password } : {}),
      },
      serviceWorkers: "block",
    });
    return { context, proxy };
  } catch (error) {
    await proxy.close();
    throw error;
  }
}

function unwrapHostname(hostname: string): string {
  return hostname.startsWith("[") && hostname.endsWith("]") ? hostname.slice(1, -1) : hostname;
}

async function allowedTarget(raw: string): Promise<URL | null> {
  const checked = await validatePublicHttpUrl(raw);
  if (!checked.ok) return null;
  const url = checked.url;
  if (url.username || url.password) return null;
  const literal = unwrapHostname(url.hostname);
  if (isIP(literal) && !isPublicConnectionAddress(literal)) return null;
  return url;
}

function respondError(response: ServerResponse, code: 403 | 407 | 502 | 503): void {
  if (response.destroyed || response.writableEnded) return;
  if (!response.headersSent) {
    const headers: Record<string, string> = { "content-type": "text/plain", connection: "close" };
    if (code === 407) headers["proxy-authenticate"] = 'Basic realm="egress"';
    response.writeHead(code, headers);
  }
  response.end(code === 407 ? "Proxy authentication required" : "Outbound connection denied");
}

function sanitizedHeaders(headers: IncomingHttpHeaders, host: string): IncomingHttpHeaders {
  const clean: IncomingHttpHeaders = { ...headers, host };
  delete clean["proxy-authorization"];
  delete clean["proxy-connection"];
  delete clean.connection;
  delete clean["keep-alive"];
  return clean;
}

/** Parse exact CONNECT authority-form without losing an explicit :443 port. */
export function parseConnectAuthority(authority: string): { port: number } | null {
  if (!authority || /[\\/@?#]/.test(authority)) return null;
  const matched = /^(?:\[[^\]]+\]|[^:[\]]+):([0-9]{1,5})$/.exec(authority);
  if (!matched) return null;
  const port = Number(matched[1]);
  return Number.isInteger(port) && port >= 1 && port <= 65535 ? { port } : null;
}

function closeSocket(socket: Duplex, code: 403 | 407 | 502 | 503): void {
  if (socket.destroyed) return;
  if (code === 407) {
    socket.end(
      'HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="egress"\r\nConnection: close\r\nContent-Length: 0\r\n\r\n',
    );
    return;
  }
  socket.end(`HTTP/1.1 ${code} Denied\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

function constantTimeMac(value: string, key: Buffer): Buffer {
  return createHmac("sha256", key).update(value).digest();
}

function isProxyAuthorized(header: string | undefined, expectedMac: Buffer | null, macKey: Buffer): boolean {
  if (!expectedMac) return true;
  if (!header?.startsWith("Basic ")) return false;
  return timingSafeEqual(constantTimeMac(header.slice("Basic ".length).trim(), macKey), expectedMac);
}

export async function startBrowserEgressProxy(
  resolver: typeof systemLookup = systemLookup,
  options: BrowserEgressProxyOptions = {},
): Promise<BrowserEgressProxy> {
  const lookup = createGuardedLookup(resolver);
  const allowedConnectPorts = options.allowedConnectPorts ?? DEFAULT_ALLOWED_CONNECT_PORTS;
  const maxConnections = options.maxConnections ?? DEFAULT_MAX_PROXY_CONNECTIONS;
  const maxConnectionsPerHost = options.maxConnectionsPerHost ?? DEFAULT_MAX_CONNECTIONS_PER_HOST;
  const maxTunnelLifetimeMs = options.maxTunnelLifetimeMs ?? DEFAULT_MAX_TUNNEL_LIFETIME_MS;
  const maxTransferBytes = options.maxTransferBytes ?? DEFAULT_MAX_TRANSFER_BYTES;

  const credentials: ProxyCredentials | undefined =
    options.requireAuth || options.credentials
      ? Object.freeze(
          options.credentials ?? {
            username: randomBytes(12).toString("hex"),
            password: randomBytes(24).toString("hex"),
          },
        )
      : undefined;
  const authMacKey = randomBytes(32);
  const expectedAuthMac = credentials
    ? constantTimeMac(Buffer.from(`${credentials.username}:${credentials.password}`).toString("base64"), authMacKey)
    : null;

  const sockets = new Set<Socket>();
  const hostConnections = new Map<string, number>();

  function acquireHostSlot(host: string): (() => void) | null {
    const active = hostConnections.get(host) ?? 0;
    if (active >= maxConnectionsPerHost) return null;
    hostConnections.set(host, active + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const remaining = (hostConnections.get(host) ?? 1) - 1;
      if (remaining <= 0) hostConnections.delete(host);
      else hostConnections.set(host, remaining);
    };
  }

  const server = createServer(async (request, response) => {
    if (!isProxyAuthorized(request.headers["proxy-authorization"], expectedAuthMac, authMacKey)) {
      respondError(response, 407);
      return;
    }
    // Chromium sends absolute-form HTTP URLs to a forward proxy. Reject
    // origin-form requests, other schemes and credential-bearing URLs.
    let target: URL | null = null;
    try {
      target = request.url ? await allowedTarget(request.url) : null;
    } catch {
      /* fail closed */
    }
    if (target?.protocol !== "http:") {
      respondError(response, 403);
      return;
    }

    const releaseHost = acquireHostSlot(target.hostname);
    if (!releaseHost) {
      respondError(response, 503);
      return;
    }

    const headers = sanitizedHeaders(request.headers, target.host);
    const outbound = httpRequest(
      target,
      {
        method: request.method,
        headers,
        lookup,
        agent: false,
        timeout: TIMEOUT_MS,
      },
      (upstream) => {
        // Preserve HTTP status/headers and stream the response; enforce a
        // hard byte cap so a single subresource cannot exhaust memory/bandwidth.
        let relayed = 0;
        response.writeHead(upstream.statusCode ?? 502, upstream.headers);
        upstream.on("data", (chunk: Buffer) => {
          relayed += chunk.byteLength;
          if (relayed > maxTransferBytes) {
            upstream.destroy(new Error("Subresource byte limit exceeded"));
            response.destroy();
          }
        });
        upstream.pipe(response);
      },
    );

    const lifetime = setTimeout(() => {
      outbound.destroy(new Error("Outbound request lifetime exceeded"));
    }, maxTunnelLifetimeMs);
    lifetime.unref();

    const cleanup = () => {
      clearTimeout(lifetime);
      releaseHost();
    };
    outbound.once("close", cleanup);
    outbound.on("timeout", () => outbound.destroy(new Error("Outbound connection timeout")));
    outbound.on("error", (error: NodeJS.ErrnoException) => {
      cleanup();
      respondError(response, error.code === "EACCES" ? 403 : 502);
    });
    request.on("aborted", () => outbound.destroy());
    request.pipe(outbound);
  });

  server.on("connection", (socket) => {
    sockets.add(socket);
    if (sockets.size > maxConnections) socket.destroy();
    socket.once("close", () => sockets.delete(socket));
    socket.on("error", () => {
      /* client socket errors are expected on abrupt browser teardown */
    });
  });

  server.on("connect", async (request: IncomingMessage, client: Socket, head: Buffer) => {
    if (!isProxyAuthorized(request.headers["proxy-authorization"], expectedAuthMac, authMacKey)) {
      closeSocket(client, 407);
      return;
    }
    // Only authority-form host:port is accepted. CONNECT is a raw TCP tunnel;
    // the browser still performs TLS/SNI verification end-to-end.
    const authority = request.url ?? "";
    const parsedAuthority = parseConnectAuthority(authority);
    if (!parsedAuthority) {
      closeSocket(client, 403);
      return;
    }
    const port = parsedAuthority.port;
    if (!allowedConnectPorts.has(port)) {
      closeSocket(client, 403);
      return;
    }
    let target: URL | null = null;
    try {
      target = await allowedTarget(`https://${authority}`);
    } catch {
      /* fail closed */
    }
    if (!target) {
      closeSocket(client, 403);
      return;
    }

    const host = unwrapHostname(target.hostname);
    const releaseHost = acquireHostSlot(host);
    if (!releaseHost) {
      closeSocket(client, 503);
      return;
    }

    const upstream = connectSocket({
      host,
      port,
      lookup,
    });
    let connected = false;
    let transferred = head.byteLength;
    const lifetime = setTimeout(() => {
      upstream.destroy(new Error("Tunnel lifetime exceeded"));
      client.destroy();
    }, maxTunnelLifetimeMs);
    lifetime.unref();

    const cleanup = () => {
      clearTimeout(lifetime);
      releaseHost();
    };
    const trackBytes = (chunk: Buffer) => {
      transferred += chunk.byteLength;
      if (transferred > maxTransferBytes) {
        upstream.destroy();
        client.destroy();
      }
    };

    upstream.setTimeout(TIMEOUT_MS, () => upstream.destroy(new Error("Outbound connection timeout")));
    upstream.once("connect", () => {
      connected = true;
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length) upstream.write(head);
      upstream.on("data", trackBytes);
      client.on("data", trackBytes);
      client.pipe(upstream);
      upstream.pipe(client);
    });
    upstream.on("error", (error: NodeJS.ErrnoException) => {
      cleanup();
      if (!connected) closeSocket(client, error.code === "EACCES" ? 403 : 502);
      else client.destroy();
      upstream.destroy();
    });
    client.once("close", () => {
      cleanup();
      upstream.destroy();
    });
    upstream.once("close", () => {
      cleanup();
      client.destroy();
    });
  });
  server.on("upgrade", (_request, socket) => closeSocket(socket, 403));

  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
  } catch (error) {
    for (const socket of sockets) socket.destroy();
    throw error;
  }
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Browser egress proxy did not bind TCP");

  return {
    url: `http://127.0.0.1:${address.port}`,
    ...(credentials ? { credentials } : {}),
    async close() {
      // CONNECT sockets are not closed by closeAllConnections: destroy all.
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    },
  };
}
