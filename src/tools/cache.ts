import type { SemanticCache } from "../cache/semantic-cache.js";
import type { SessionMemory } from "../memory/session-memory.js";
import type { SearchProvider } from "../providers/base.js";
import { ClearCacheSchema } from "./schemas.js";
import { textResult, type ToolResult } from "./types.js";

export function createClearCacheHandler({
  cache,
  sessionMemory,
  providers = () => [],
}: {
  cache: () => SemanticCache;
  sessionMemory: () => SessionMemory;
  providers?: () => SearchProvider[];
}) {
  return async (args: unknown): Promise<ToolResult> => {
    const { target = "cache" } = ClearCacheSchema.parse(args ?? {});
    let clearedCache = false;
    let clearedMemoryNotes = 0;

    if (target === "cache" || target === "all") {
      await cache().clearSearchCache();
      for (const provider of providers()) provider.clearCachedEmpty?.();
      clearedCache = true;
    }
    if (target === "memory" || target === "all") {
      clearedMemoryNotes = sessionMemory().clear();
    }

    const parts: string[] = [];
    if (clearedCache) parts.push("web/search cache cleared");
    if (target === "memory" || target === "all") parts.push(`${clearedMemoryNotes} session memory notes deleted`);
    return textResult(`Cleared (${target}): ${parts.join("; ")}.`, {
      target,
      clearedCache,
      clearedMemoryNotes,
    });
  };
}
