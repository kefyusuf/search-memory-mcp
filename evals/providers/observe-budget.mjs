import { observeLimits } from "./observe-limits.mjs";
// Dedicated serial benchmark process only. Forward the original duration and signal unchanged.
export function observeBudget(provider, rows) {
  const watched = observeLimits(provider, rows);
  if (watched === provider) return provider;
  return {
    ...provider,
    async execute(...args) {
      const timers = [];
      const original = AbortSignal.timeout;
      const index = rows.length;
      AbortSignal.timeout = function (ms) {
        timers.push(ms);
        return original.call(AbortSignal, ms);
      };
      try {
        return await watched.execute(...args);
      } finally {
        AbortSignal.timeout = original;
        rows[index].timers = timers;
      }
    },
  };
}
