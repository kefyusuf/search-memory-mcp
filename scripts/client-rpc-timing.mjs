// Explicit qualification only: timing/count metadata, never prompts or result text.
export function createRpcTimingObserver({ now = () => performance.now() } = {}) {
  const pending = new Map();
  return (direction, message) => {
    if (direction === "client" && message.id !== undefined) {
      pending.set(message.id, { at: now(), tool: message.method === "tools/call" ? message.params?.name : undefined });
      return {};
    }
    if (direction !== "server" || message.id === undefined) return {};
    const request = pending.get(message.id);
    if (!request) return {};
    pending.delete(message.id);
    const metrics = { rpcDurationMs: Math.max(0, Math.round(now() - request.at)) };
    const payload = message.result?.structuredContent;
    if (request.tool === "web_search" && !message.error && !message.result?.isError && payload) {
      if (["hit", "miss"].includes(payload.meta?.cache)) metrics.searchCache = payload.meta.cache;
      if (Array.isArray(payload.results)) metrics.resultCount = payload.results.length;
      if (Array.isArray(payload.providerAttempts)) {
        metrics.providerAttempts = payload.providerAttempts.map((attempt) => ({
          provider: ["duckduckgo", "marginalia", "bing"].includes(attempt.provider) ? attempt.provider : "other",
          status: ["ok", "empty", "error", "backoff", "deferred"].includes(attempt.status) ? attempt.status : "unknown",
          ...(Number.isFinite(attempt.durationMs) ? { durationMs: attempt.durationMs } : {}),
          ...(attempt.cachedEmpty === true ? { cachedEmpty: true } : {}),
          ...(attempt.resumed === true ? { resumed: true } : {}),
          ...(Number.isFinite(attempt.requestedWaitMs) && attempt.requestedWaitMs >= 0
            ? { requestedWaitMs: attempt.requestedWaitMs }
            : {}),
          ...(attempt.phaseTimings && typeof attempt.phaseTimings === "object"
            ? {
                phaseTimings: Object.fromEntries(
                  [
                    "transportAttempts",
                    "emptyRetries",
                    "validationTimeouts",
                    "validationReuseHits",
                    "extendedValidationReuseHits",
                    "fallbackDnsStarts",
                    "fallbackDnsUses",
                    "ddgDnsDeferrals",
                    "recoveryTripsAvoided",
                    "urlValidationMs",
                    "dns4Ms",
                    "dns6Ms",
                    "socketLookupMs",
                    "connectAndHeadersMs",
                    "bodyMs",
                    "parseMs",
                    "waitMs",
                  ]
                    .filter(
                      (key) =>
                        Number.isFinite(attempt.phaseTimings[key]) &&
                        attempt.phaseTimings[key] >= 0 &&
                        (![
                          "emptyRetries",
                          "validationTimeouts",
                          "validationReuseHits",
                          "extendedValidationReuseHits",
                          "fallbackDnsStarts",
                          "fallbackDnsUses",
                          "ddgDnsDeferrals",
                          "recoveryTripsAvoided",
                        ].includes(key) ||
                          Number.isSafeInteger(attempt.phaseTimings[key])),
                    )
                    .map((key) => [key, attempt.phaseTimings[key]]),
                ),
              }
            : {}),
        }));
      }
    }
    return metrics;
  };
}
