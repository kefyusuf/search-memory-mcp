import { z } from "zod";

export const SearchSchema = z.object({
  query: z
    .string()
    .min(1)
    .refine((query) => query.trim().length > 0, "Query must not be blank")
    .describe("The search query to perform"),
  expand_query: z
    .boolean()
    .optional()
    .describe(
      "If true, search the original query plus up to two rewritten variants and fuse results. Default false; increases provider requests.",
    ),
  deep: z
    .boolean()
    .optional()
    .describe(
      "If true, fetch the top result pages and extract a direct answer. If false (default), return a ranked list of results quickly without page fetching.",
    ),
  max_results: z
    .number()
    .int()
    .min(1)
    .max(10)
    .optional()
    .describe("Maximum number of results to return (1-10, default 5)."),
  domain: z.string().min(1).optional().describe("Optional domain filter, for example react.dev or github.com."),
  from_date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .describe("Optional inclusive lower date bound (YYYY-MM-DD). Results without a detectable date are kept."),
  to_date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .describe("Optional inclusive upper date bound (YYYY-MM-DD). Results without a detectable date are kept."),
  format: z
    .enum(["text", "json"])
    .optional()
    .describe(
      "Response format. text (default) for readable Markdown-like output, json for machine-readable structured results.",
    ),
  strategy: z
    .enum(["fallback", "aggregate", "auto"])
    .optional()
    .describe(
      "Search execution strategy. fallback tries providers in order and stops at the first success. aggregate queries all available providers and fuses results with Reciprocal Rank Fusion. auto detects search intent and selects a configured-provider plan before using the existing fallback or aggregate execution path.",
    ),
});

export const ResearchSchema = z.object({
  query: z
    .string()
    .min(1)
    .refine((query) => query.trim().length > 0, "Query must not be blank")
    .describe("Question or topic to research."),
  max_sources: z.number().int().min(1).max(5).optional().describe("Web pages to read (1-5, default 3)."),
  index: z.boolean().optional().describe("Add the pages read to the knowledge base (default true)."),
  domain: z.string().min(1).optional().describe("Optional domain filter for the web search."),
  from_date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .describe("Optional inclusive lower date bound (YYYY-MM-DD)."),
  to_date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .describe("Optional inclusive upper date bound (YYYY-MM-DD)."),
});

export const FetchSchema = z.object({
  url: z.string().url().describe("The URL of the webpage to fetch and convert to markdown"),
  force_refresh: z.boolean().optional().describe("If true, bypass cache and fetch fresh content from the web"),
});

export const ServerStatusSchema = z.object({});

export const IngestDocumentSchema = z
  .object({
    content: z.string().min(1).max(2_000_000).optional().describe("Document text to index (Markdown or plain text)."),
    path: z
      .string()
      .min(1)
      .optional()
      .describe("Local file to index (PDF, DOCX, EPUB, HTML or text) inside INGEST_ALLOWED_DIRS."),
    title: z.string().optional().describe("Optional document title."),
    source: z.string().optional().describe("Optional source identifier, usually a URL or file path."),
    category: z.string().optional().describe("Optional category label, e.g. docs, notes, research."),
  })
  .refine(
    (input) => (input.content === undefined) !== (input.path === undefined),
    "Provide either content or path, not both.",
  );

export const IndexUrlSchema = z.object({
  url: z.string().url().describe("URL to fetch and index into the local knowledge base."),
  title: z.string().optional().describe("Optional title override for the indexed document."),
  force_refresh: z.boolean().optional().describe("If true, bypass content cache when fetching."),
});

export const SearchIndexSchema = z.object({
  query: z.string().min(1).describe("Hybrid search query over the local knowledge index."),
  max_results: z.number().int().min(1).max(20).optional().describe("Maximum chunks to return (1-20, default 5)."),
  source: z.string().optional().describe("Optional source filter, usually a URL or file path."),
  format: z.enum(["text", "json"]).optional().describe("Response format: text (default) or json."),
});

export const ListIndexSchema = z.object({
  limit: z.number().int().min(1).max(200).optional().describe("Maximum documents to return (1-200, default 50)."),
});

export const RememberSchema = z.object({
  text: z.string().min(1).max(10_000).describe("Short fact or note to remember for later turns."),
  topic: z.string().optional().describe("Optional topic label for grouping."),
  tags: z.array(z.string()).optional().describe("Optional tags for search."),
  session: z.string().optional().describe("Optional session id to scope the note."),
});

export const RecallSchema = z.object({
  query: z.string().optional().describe("Optional search text. Omit to list recent notes."),
  topic: z.string().optional().describe("Optional topic filter."),
  session: z.string().optional().describe("Optional session filter."),
  limit: z.number().int().min(1).max(50).optional().describe("Maximum notes to return (default 10)."),
});

export const ForgetSchema = z.object({
  id: z.string().min(1).describe("Note id to delete."),
});

export const FindRelatedSchema = z.object({
  entity: z.string().min(1).describe("Entity name, e.g. Kubernetes or PgBouncer"),
  limit: z.number().int().min(1).max(20).optional().describe("Maximum related items (default 10)"),
});

export const ForgetDocumentSchema = z
  .object({
    id: z
      .string()
      .min(1)
      .optional()
      .describe("Full document id returned by ingest_document, index_url, or list_index."),
    source: z.string().min(1).optional().describe("Exact document source URL or path to delete."),
  })
  .refine(
    (input) => (input.id === undefined) !== (input.source === undefined),
    "Provide either id or source, not both.",
  );

export const ClearCacheSchema = z.object({
  target: z
    .enum(["cache", "memory", "all"])
    .optional()
    .describe(
      "What to clear: cache (web/search cache, default), memory (session notes), or all (cache + session notes).",
    ),
});

export type ToolJsonInputSchema = {
  type: "object";
  properties: Record<string, object>;
  required: string[];
  [key: string]: unknown;
};

/**
 * Generates an MCP-compatible JSON Schema directly from the runtime Zod schema
 * so advertised input schemas and runtime validation can never drift apart.
 */
export function zodToToolInputSchema(schema: z.ZodType, extra: Record<string, unknown> = {}): ToolJsonInputSchema {
  const generated = z.toJSONSchema(schema, { unrepresentable: "any", io: "input" }) as Record<string, unknown>;
  const { $schema: _ignored, properties, required, ...rest } = generated;
  return {
    ...rest,
    type: "object",
    properties: (properties as Record<string, object> | undefined) ?? {},
    required: Array.isArray(required) ? (required as string[]) : [],
    ...extra,
  };
}
