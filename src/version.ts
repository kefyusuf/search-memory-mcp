import { createRequire } from "node:module";

/**
 * The MCP server identity follows the npm package version instead of a
 * hand-maintained literal that drifted across releases. Lives in its own
 * module so providers can use it without importing the composition root.
 */
export const SERVER_VERSION: string = createRequire(import.meta.url)("../package.json").version;
