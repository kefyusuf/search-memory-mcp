import { Agent, fetch as undiciFetch, type RequestInit as UndiciRequestInit } from "undici";
import { lookup as systemLookup } from "node:dns";
import { isIP } from "node:net";
import { createGuardedLookup, isPublicConnectionAddress } from "./guarded-lookup.js";
import { validatePublicHttpUrl } from "../ssrf.js";
import { measureProviderPhase } from "../runtime/provider-timing.js";

/**
 * Per-request dispatcher; never change the process-wide Node/Undici dispatcher.
 * At socket creation, the lookup callback returns only policy-allowed addresses,
 * preserving the origin hostname for HTTP Host, TLS SNI and certificate checks.
 *
 * IP-literal URLs skip DNS lookup in Node, so URL validation is mandatory.
 * Browser/Playwright traffic does not use this transport and remains in #54.
 */
export class BlockedFetchUrlError extends Error {
  constructor() {
    super("HTTP fetch blocked by outbound URL policy");
    this.name = "BlockedFetchUrlError";
  }
}

/** Distinguish socket-policy denial from an ordinary network error: never
 * retry a denied address in the unguarded browser fallback. */
export function isGuardedFetchRejection(error: unknown): boolean {
  let cause = error;
  for (let i = 0; i < 4 && cause && typeof cause === "object"; i += 1) {
    if (cause instanceof BlockedFetchUrlError || ("code" in cause && cause.code === "EACCES")) return true;
    cause = "cause" in cause ? cause.cause : undefined;
  }
  return false;
}

/**
 * HTTP-only guarded fetch. It rejects unsafe URL literals before any socket is
 * acquired and never follows redirects without the caller revalidating each hop.
 *
 * The caller must either consume or cancel the response body before reusing the
 * connection. Undici checks destinations on each new connection, not on reuse.
 */
const createdAgents: Agent[] = [];

export function createGuardedHttpFetcher(
  resolver: typeof systemLookup = systemLookup,
): (url: string, init?: RequestInit) => Promise<Response> {
  // Keep unhinted origins warm across sequential provider waits and fallback gaps.
  // Server keep-alive hints and their existing threshold/maximum still apply.
  const httpAgent = new Agent({ keepAliveTimeout: 10_000, connect: { lookup: createGuardedLookup(resolver) } });
  createdAgents.push(httpAgent);

  return async (url: string, init: RequestInit = {}): Promise<Response> => {
    const signal = init.signal;
    signal?.throwIfAborted();
    // Platform DNS promises cannot be cancelled individually. Stop awaiting
    // validation on abort; late completion must never proceed to HTTP dispatch.
    const validation = await measureProviderPhase(
      "urlValidationMs",
      () =>
        new Promise<Awaited<ReturnType<typeof validatePublicHttpUrl>>>((resolve, reject) => {
          const onAbort = () => {
            signal?.removeEventListener("abort", onAbort);
            reject(signal?.reason);
          };
          signal?.addEventListener("abort", onAbort, { once: true });
          validatePublicHttpUrl(url).then(
            (value) => {
              signal?.removeEventListener("abort", onAbort);
              resolve(value);
            },
            (error) => {
              signal?.removeEventListener("abort", onAbort);
              reject(error);
            },
          );
        }),
    );
    signal?.throwIfAborted();
    if (!validation.ok) throw new BlockedFetchUrlError();

    // DNS lookup is bypassed for IP literals. Apply the same peer-address
    // policy BEFORE opening a socket, including IPv4-mapped/unspecified IPv6.
    const bracketed = validation.url.hostname;
    const literal = bracketed.startsWith("[") && bracketed.endsWith("]") ? bracketed.slice(1, -1) : bracketed;
    if (isIP(literal) && !isPublicConnectionAddress(literal)) {
      throw new BlockedFetchUrlError();
    }

    // Node's built-in fetch rejects an external undici 8 dispatcher (handler
    // contract); the casts bridge undici's Node-typed fetch declarations.
    const options = { ...init, redirect: "manual" as const, dispatcher: httpAgent };
    return measureProviderPhase(
      "connectAndHeadersMs",
      () => undiciFetch(url, options as unknown as UndiciRequestInit) as unknown as Promise<Response>,
    );
  };
}

/** Closes all Undici guarded HTTP agents during graceful process shutdown. */
export async function closeGuardedHttpAgents(): Promise<void> {
  const agents = createdAgents.splice(0);
  await Promise.allSettled(agents.map((agent) => agent.close()));
}

export const guardedHttpFetch = createGuardedHttpFetcher();
