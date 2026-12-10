import type { Server } from "node:http";

/**
 * Gracefully drains an HTTP server:
 * 1. Stops accepting new connections (`server.close()`).
 * 2. Closes idle keep-alive sockets (`server.closeIdleConnections()`).
 * 3. Allows in-flight requests up to `timeoutMs` to complete before forcibly
 *    closing remaining sockets via `server.closeAllConnections()`.
 */
export async function drainHttpServer(server: Server, timeoutMs = 10_000): Promise<void> {
  if (!server.listening) return;

  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      server.closeAllConnections?.();
      finish();
    }, timeoutMs);
    timer.unref();

    server.close(() => finish());
    server.closeIdleConnections?.();
  });
}
