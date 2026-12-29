export function observeLimits(provider, observations) {
  if (!["bing", "duckduckgo"].includes(provider.name)) return provider;
  return {
    ...provider,
    async execute(...args) {
      const entry = { provider: provider.name, ready: args[3] === true, timeout: false };
      observations.push(entry);
      try {
        return await provider.execute(...args);
      } catch (error) {
        entry.timeout = error?.name === "TimeoutError";
        throw error;
      }
    },
  };
}
