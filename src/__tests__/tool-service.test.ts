import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebSearchServer } from "../index.js";
import { createHostedRequestContext, createLocalRequestContext, PERMISSIONS } from "../runtime/request-context.js";

function hosted() {
  return createHostedRequestContext({
    authorization: { subject: "alice", audiences: ["mcp"], expiresAt: Date.now() + 60_000, scopes: PERMISSIONS },
    membership: { principalId: "alice", tenantId: "tenant-a", workspaceId: "workspace-a", permissions: PERMISSIONS },
    expectedAudience: "mcp",
    requestId: "r1",
    deadlineAt: Date.now() + 30_000,
    signal: new AbortController().signal,
  });
}
describe("WebSearchServer tool service", () => {
  const servers: WebSearchServer[] = [];
  const createServer = () => {
    const server = new WebSearchServer();
    servers.push(server);
    return server;
  };
  beforeEach(() => {
    vi.stubEnv("CACHE_DB_PATH", ":memory:");
    vi.stubEnv("NODE_ENV", "test");
  });
  afterEach(async () => {
    while (servers.length > 0) {
      await servers.pop()?.close();
    }
    vi.unstubAllEnvs();
  });

  it("preserves local memory tools through the transport-independent entry point", async () => {
    const server = createServer();
    const saved = await server.callTool(
      "remember",
      { text: "Local note", session: "local-session" },
      createLocalRequestContext(),
    );
    expect(saved.isError).not.toBe(true);
    const recalled = await server.callTool("recall", { session: "local-session" }, createLocalRequestContext());
    expect(recalled.content[0].text).toContain("Local note");
  });

  it("rejects hosted calls for every built-in tool until its dependencies are tenant-safe", async () => {
    const server = createServer();
    for (const name of [
      "web_search",
      "fetch_content",
      "server_status",
      "ingest_document",
      "index_url",
      "search_index",
      "list_index",
      "remember",
      "recall",
      "forget",
      "find_related",
      "research",
    ]) {
      const result = await server.callTool(name, { text: "Hosted leak" }, hosted());
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toBe("Request rejected: execution_mode_unavailable");
    }
    const notes = await server.callTool("recall", {}, createLocalRequestContext());
    expect(notes.content[0].text).not.toContain("Hosted leak");
  });

  it("does not accept credentials or a local execution mode from arguments", async () => {
    const server = createServer();
    const result = await server.callTool(
      "remember",
      { text: "Leak", context: createLocalRequestContext(), mode: "local" },
      {},
    );
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toBe("Request rejected: invalid_context");
  });

  it("throws JSON-RPC InvalidParams (-32602) for unknown tools and validation errors", async () => {
    const server = createServer();
    await expect(server.callTool("missing", {}, createLocalRequestContext())).rejects.toMatchObject({
      code: ErrorCode.InvalidParams,
      message: expect.stringContaining("Unknown tool: missing"),
    });
    await expect(server.callTool("missing", {}, createLocalRequestContext())).rejects.toBeInstanceOf(McpError);
    await expect(server.callTool("web_search", { query: "" }, createLocalRequestContext())).rejects.toMatchObject({
      code: ErrorCode.InvalidParams,
      message: expect.stringContaining("Invalid arguments:"),
    });
  });
});
