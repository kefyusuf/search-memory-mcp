import Database from "better-sqlite3";

const MIN_MAJOR = 22;
const MIN_MINOR = 22;
const MIN_PATCH = 2;
const MAX_MAJOR = 25;
const DOCKER_IMAGE = "ghcr.io/kefyusuf/search-memory-mcp:latest";

/** Node versions supported by package.json engines (>=22.22.2 <26, aligned with jsdom 31 and better-sqlite3 v13). */
export function isSupportedNodeVersion(version: string): boolean {
  const [major, minor = 0, patch = 0] = version.replace(/^v/, "").split(".").map(Number);
  if (major === MIN_MAJOR) {
    if (minor !== MIN_MINOR) return minor > MIN_MINOR;
    return patch >= MIN_PATCH;
  }
  return major > MIN_MAJOR && major <= MAX_MAJOR;
}

/**
 * Opens an in-memory SQLite database to prove the native binding loads.
 * Returns null when it works, otherwise a message with the fixes.
 */
export function checkSqliteBinding({
  open = () => new Database(":memory:").close(),
  nodeVersion = process.version,
}: {
  open?: () => void;
  nodeVersion?: string;
} = {}): string | null {
  try {
    open();
    return null;
  } catch (error) {
    const reason = error instanceof Error ? error.message.split("\n")[0] : String(error);
    const lines = ["Search Memory MCP could not load its SQLite module (better-sqlite3).", `Reason: ${reason}`, ""];
    if (!isSupportedNodeVersion(nodeVersion)) {
      lines.push(`Node ${nodeVersion} is not supported. Use Node 24 (supported: 22.22.2 to 25), then reinstall.`, "");
    }
    lines.push(
      "better-sqlite3 v13+ bundles prebuilt N-API binaries for supported Node versions (no install scripts needed).",
      "Fix it in the project folder:",
      "  1. Use Node 24 (for example: nvm install 24 && nvm use 24).",
      "  2. Reinstall clean dependencies: npm ci",
      "  3. On an uncommon architecture without a bundled N-API prebuild, install C++ build tools and run: npm rebuild better-sqlite3",
      "",
      "Or run it in Docker with nothing to install on the host:",
      `  docker run -i --rm -v search-memory-data:/app/data ${DOCKER_IMAGE}`,
    );
    return lines.join("\n");
  }
}
