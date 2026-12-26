import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

/** Package-manager links must resolve, while imports from eval/non-file callers stay inert. */
export function isMainModule(moduleUrl: string, entryPath: string | undefined): boolean {
  if (!entryPath) return false;
  try {
    return moduleUrl === pathToFileURL(realpathSync(entryPath)).href;
  } catch {
    return false;
  }
}
