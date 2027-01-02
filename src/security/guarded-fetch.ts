import { Agent, fetch as undiciFetch, type RequestInit as UndiciRequestInit } from "undici";
import { lookup as systemLookup } from "node:dns";
import { isIP } from "node:net";
import { AsyncLocalStorage } from "node:async_hooks";
import { createGuardedLookup, isPublicConnectionAddress } from "./guarded-lookup.js";
import { validatePublicHttpUrl } from "../ssrf.js";
import {
  createProviderTimings,
  measureProviderPhase,
  recordFallbackEvent,
  withProviderTimings,
  recordProviderValidationTimeout,
  recordProviderValidationReuse,
} from "../runtime/provider-timing.js";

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

type GuardedFetchOptions = { reuseValidation?: boolean; validationTimeoutMs?: number; validationReuseMs?: number };

export class ProviderValidationTimeoutError extends Error {
  constructor() {
    super("Provider URL validation exceeded its wait budget");
    this.name = "ProviderValidationTimeoutError";
  }
}
const VALIDATION_REUSE_MS = 10_000;
const MAX_VALIDATION_REUSE_MS = 30_000;
const MAX_VALIDATED_ORIGINS = 128;

type FallbackCheck = {
  origin: string;
  delayMs: number;
  available: () => boolean;
  watched?: boolean;
  pending?: Promise<{ ok: boolean; observedAt: number }>;
};
const fallbackCheck = new AsyncLocalStorage<FallbackCheck>();

/** Share at most one DNS check between two sequential attempts of the same search. */
export function createFallbackPrecheck(origin: string, delayMs: number, available: () => boolean) {
  const check: FallbackCheck = { origin, delayMs, available };
  return <T>(attempt: () => T): T => fallbackCheck.run(check, attempt);
}

function watchHeaders(
  check: FallbackCheck,
  startedAt: number,
  validatedAt: ReadonlyMap<string, number>,
  signal: AbortSignal | null | undefined,
) {
  // Only the initial connection is eligible. DNS-only stalls, redirects, retries
  // and response bodies cannot start another lookup.
  if (check.watched) return;
  check.watched = true;
  const delay = startedAt + check.delayMs - performance.now();
  if (delay <= 0) return;
  return setTimeout(
    AsyncLocalStorage.bind(() => {
      if (signal?.aborted || !check.available()) return;
      const observedAt = validatedAt.get(check.origin);
      if (observedAt !== undefined && performance.now() - observedAt < VALIDATION_REUSE_MS) return;
      recordFallbackEvent("fallbackDnsStarts");
      // Do not charge the backup's DNS phases to the primary. Unused or cancelled
      // checks never write the origin cache or dispatch an HTTP request.
      check.pending = withProviderTimings(createProviderTimings(), () =>
        validatePublicHttpUrl(check.origin).then(
          ({ ok }) => ({ ok, observedAt: performance.now() }),
          () => ({ ok: false, observedAt: performance.now() }),
        ),
      );
    }),
    delay,
  );
}

export function createGuardedHttpFetcher(
  resolver: typeof systemLookup = systemLookup,
): (url: string, init?: RequestInit, options?: GuardedFetchOptions) => Promise<Response> {
  // Keep unhinted origins warm across sequential provider waits and fallback gaps.
  // Server keep-alive hints and their existing threshold/maximum still apply.
  const httpAgent = new Agent({ keepAliveTimeout: 10_000, connect: { lookup: createGuardedLookup(resolver) } });
  createdAgents.push(httpAgent);
  // This caches only preflight authorization, never addresses for a new socket.
  // Existing sockets remain connected to their originally checked public peer;
  // every new socket still passes createGuardedLookup, including after rebinding.
  const validatedAt = new Map<string, number>();
  const remember = (origin: string, at: number) => {
    if ((validatedAt.get(origin) ?? -Infinity) >= at) return;
    validatedAt.delete(origin);
    // Expired entries are never served. Insertion order bounds storage.
    if (validatedAt.size >= MAX_VALIDATED_ORIGINS) {
      const oldest = validatedAt.keys().next().value;
      if (oldest !== undefined) validatedAt.delete(oldest);
    }
    validatedAt.set(origin, at);
  };

  return async (url: string, init: RequestInit = {}, options: GuardedFetchOptions = {}): Promise<Response> => {
    const signal = init.signal;
    const check = options.reuseValidation ? fallbackCheck.getStore() : undefined;
    const startedAt = check ? performance.now() : 0;
    signal?.throwIfAborted();
    // Platform DNS promises cannot be cancelled individually. Stop awaiting
    // validation on abort; late completion must never proceed to HTTP dispatch.
    const validation = await measureProviderPhase(
      "urlValidationMs",
      () =>
        new Promise<Awaited<ReturnType<typeof validatePublicHttpUrl>>>((resolve, reject) => {
          const controller = new AbortController();
          // Bind the invocation scope when scheduling, including injected/fake timers.
          const recordTimeout = AsyncLocalStorage.bind(recordProviderValidationTimeout);
          const validationSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
          const timer =
            options.validationTimeoutMs === undefined
              ? undefined
              : setTimeout(() => {
                  recordTimeout();
                  controller.abort(new ProviderValidationTimeoutError());
                }, options.validationTimeoutMs);
          const cleanup = () => {
            clearTimeout(timer);
            validationSignal.removeEventListener("abort", onAbort);
          };
          const onAbort = () => {
            cleanup();
            reject(validationSignal.reason);
          };
          validationSignal.addEventListener("abort", onAbort, { once: true });
          const validate = async (): Promise<Awaited<ReturnType<typeof validatePublicHttpUrl>>> => {
            // Parse every URL, even on hits: cached origin permission cannot bless
            // an unsupported protocol or a different literal/hostname/port.
            const parsed = URL.parse(url);
            const reusable =
              options.reuseValidation && parsed && (parsed.protocol === "https:" || parsed.protocol === "http:");
            if (reusable) {
              const requestedMs = options.validationReuseMs ?? VALIDATION_REUSE_MS;
              const reuseMs = Number.isFinite(requestedMs)
                ? Math.min(MAX_VALIDATION_REUSE_MS, Math.max(0, requestedMs))
                : VALIDATION_REUSE_MS;
              let observedAt = validatedAt.get(parsed.origin);
              // Join only the exact backup origin, under its original timeout.
              // Consume denials too, without a second DNS attempt.
              const pending = check?.origin === parsed.origin ? check.pending : undefined;
              if (pending && check) {
                delete check.pending;
                recordFallbackEvent("fallbackDnsUses");
                const prepared = await pending;
                validationSignal.throwIfAborted();
                if (!prepared.ok) throw new BlockedFetchUrlError();
                observedAt = prepared.observedAt;
              }
              const age = observedAt === undefined ? Infinity : performance.now() - observedAt;
              // A longer-horizon caller cannot lend its policy to a shorter one;
              // hits never move the original successful observation timestamp.
              if (observedAt !== undefined && age >= 0 && age < reuseMs) {
                if (pending) remember(parsed.origin, observedAt);
                else recordProviderValidationReuse(age >= VALIDATION_REUSE_MS);
                return { ok: true, url: parsed };
              }
            }
            const result = await validatePublicHttpUrl(url);
            validationSignal.throwIfAborted();
            if (reusable && result.ok) remember(parsed.origin, performance.now());
            return result;
          };
          validate().then(
            (value) => {
              cleanup();
              resolve(value);
            },
            (error) => {
              cleanup();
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
    const watch =
      check && check.origin !== validation.url.origin ? watchHeaders(check, startedAt, validatedAt, signal) : undefined;
    const requestOptions = { ...init, redirect: "manual" as const, dispatcher: httpAgent };
    try {
      return await measureProviderPhase(
        "connectAndHeadersMs",
        () => undiciFetch(url, requestOptions as unknown as UndiciRequestInit) as unknown as Promise<Response>,
      );
    } finally {
      clearTimeout(watch);
    }
  };
}

/** Closes all Undici guarded HTTP agents during graceful process shutdown. */
export async function closeGuardedHttpAgents(): Promise<void> {
  const agents = createdAgents.splice(0);
  await Promise.allSettled(agents.map((agent) => agent.close()));
}

export const guardedHttpFetch = createGuardedHttpFetcher();
