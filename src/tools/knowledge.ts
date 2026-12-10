import { basename } from "node:path";
import type { EntityGraph } from "../graph/entity-graph.js";
import type { KnowledgeChunkHit, KnowledgeIndex } from "../knowledge/index-store.js";
import type { TokenBucket } from "../rate-limiter.js";
import {
  assertRequestAuthorization,
  InvocationError,
  throwIfAborted,
  type RequestContext,
} from "../runtime/request-context.js";
import { parseAllowedDirs, readLocalDocument, LocalFileError } from "../documents/local-files.js";
import { UNTRUSTED_NOTICE, wrapUntrusted } from "../security/untrusted.js";
import { rewriteQuery } from "../search/query-rewrite.js";
import { validatePublicHttpUrl } from "../ssrf.js";
import { buildIndexHitJson, formatToolResult } from "../format/structured-output.js";
import type { ContentLoader, UrlValidator } from "./fetch.js";
import {
  FindRelatedSchema,
  ForgetDocumentSchema,
  IndexUrlSchema,
  IngestDocumentSchema,
  ListIndexSchema,
  SearchIndexSchema,
} from "./schemas.js";
import {
  blockedUrlError,
  errorResult,
  maskedErrorResult,
  rateLimitError,
  textResult,
  type ToolResult,
} from "./types.js";

export type KnowledgeToolDeps = {
  knowledgeIndex: KnowledgeIndex;
  entityGraph: EntityGraph;
  embed: (text: string, signal?: AbortSignal) => Promise<number[]>;
  fetchContent: ContentLoader;
  fetchLimiter: TokenBucket;
  validateUrl?: UrlValidator;
  /** Directories ingest_document may read files from; empty disables local files. */
  allowedDirs?: (() => string[]) | undefined;
  /** Optional hosted request context for mid-flight authorization rechecks before persisting writes. */
  context?: RequestContext;
};

export function createKnowledgeHandlers({
  knowledgeIndex,
  entityGraph,
  embed,
  fetchContent,
  fetchLimiter,
  validateUrl = validatePublicHttpUrl,
  allowedDirs = () => parseAllowedDirs(process.env.INGEST_ALLOWED_DIRS),
  context,
}: KnowledgeToolDeps) {
  const collectExistingIdsForSource = (source: string | undefined): string[] => {
    const trimmed = source?.trim();
    if (!trimmed || trimmed === "inline" || typeof knowledgeIndex.findDocBySource !== "function") return [];
    const existing = knowledgeIndex.findDocBySource(trimmed);
    return existing ? [existing.id] : [];
  };

  const ingest = (input: { content: string; title?: string; source?: string; category?: string }) => {
    const previousIds = collectExistingIdsForSource(input.source);
    const doc = knowledgeIndex.ingest(input);
    let entityCount: number;
    try {
      entityCount = entityGraph.indexDocument({
        docId: doc.id,
        source: doc.source,
        title: doc.title,
        content: doc.content,
      });
    } catch (error) {
      // Compensate so a graph write failure never leaves an orphaned doc in KnowledgeIndex.
      try {
        knowledgeIndex.deleteDoc?.(doc.id);
      } catch (rollbackError) {
        console.error("Failed to roll back knowledge doc after entity graph error:", rollbackError);
      }
      try {
        entityGraph.deleteDocument?.(doc.id);
      } catch {
        /* ignore cleanup errors on failing graph */
      }
      throw error;
    }

    // Remove superseded copies for the same explicit source only after the replacement succeeded.
    for (const oldId of previousIds) {
      if (oldId === doc.id) continue;
      knowledgeIndex.deleteDoc?.(oldId);
      entityGraph.deleteDocument?.(oldId);
    }
    return { doc, entityCount };
  };

  return {
    async ingest_document(args: unknown, signal?: AbortSignal): Promise<ToolResult> {
      throwIfAborted(signal);
      const { content, path, title, source, category } = IngestDocumentSchema.parse(args);
      try {
        const input =
          path === undefined
            ? {
                content: content as string,
                ...(title !== undefined ? { title } : {}),
                ...(source !== undefined ? { source } : {}),
                ...(category !== undefined ? { category } : {}),
              }
            : await (async () => {
                const file = await readLocalDocument(path, { allowedDirs: allowedDirs() });
                throwIfAborted(signal);
                return {
                  content: file.text,
                  title: title ?? file.title ?? basename(file.path),
                  source: source ?? file.path,
                  category: category ?? "file",
                };
              })();
        const { doc, entityCount } = ingest(input);
        return textResult(
          `Indexed document "${doc.title}" (id=${doc.id})\nSource: ${doc.source}\nChunks: ${doc.chunkCount}\nEntities: ${entityCount}\nCategory: ${doc.category}`,
          {
            id: doc.id,
            title: doc.title,
            source: doc.source,
            category: doc.category,
            chunkCount: doc.chunkCount,
            entityCount,
          },
        );
      } catch (error) {
        if (error instanceof InvocationError) throw error;
        if (error instanceof LocalFileError) return errorResult(error.message);
        return maskedErrorResult("ingest_failed", error, "ingest_document");
      }
    },

    async index_url(args: unknown, signal?: AbortSignal): Promise<ToolResult> {
      throwIfAborted(signal);
      const limited = rateLimitError(fetchLimiter, "index_url", "RATE_LIMIT_FETCH_PER_MIN", "20");
      if (limited) return limited;

      const { url, title, force_refresh } = IndexUrlSchema.parse(args);

      const validation = await validateUrl(url);
      throwIfAborted(signal);
      if (!validation.ok) return blockedUrlError(validation.hostname ?? url);

      if (!force_refresh && typeof knowledgeIndex.findDocBySource === "function") {
        const existing = knowledgeIndex.findDocBySource(url);
        if (existing) {
          return textResult(
            `Already indexed (${existing.chunkCount} chunks, id=${existing.id}; pass force_refresh=true to re-index)\n\n${wrapUntrusted(
              `Already indexed ${url}\nTitle: ${existing.title}\nChunks: ${existing.chunkCount}\nDoc ID: ${existing.id}`,
              url,
            )}`,
            {
              untrustedContentNotice: UNTRUSTED_NOTICE,
              id: existing.id,
              url,
              title: existing.title,
              chunkCount: existing.chunkCount,
              alreadyIndexed: true,
            },
          );
        }
      }

      const result = await fetchContent(url, force_refresh ?? false, signal);
      throwIfAborted(signal);
      if (result.kind === "error") {
        return errorResult(`Could not fetch page for indexing: ${result.reason}`);
      }

      if (context) {
        await assertRequestAuthorization(context);
      }

      try {
        const { doc, entityCount } = ingest({
          content: result.text,
          title: title || url,
          source: url,
          category: "web",
        });
        return textResult(
          `Indexed ${doc.chunkCount} chunks (${entityCount} entities, id=${doc.id})\n\n${wrapUntrusted(
            `Indexed ${url}\nTitle: ${doc.title}\nChunks: ${doc.chunkCount}\nEntities: ${entityCount}\nDoc ID: ${doc.id}`,
            url,
          )}`,
          {
            untrustedContentNotice: UNTRUSTED_NOTICE,
            id: doc.id,
            url,
            title: doc.title,
            chunkCount: doc.chunkCount,
            entityCount,
            alreadyIndexed: false,
          },
        );
      } catch (error) {
        if (error instanceof InvocationError) throw error;
        return maskedErrorResult("index_failed", error, "index_url");
      }
    },

    async search_index(args: unknown, signal?: AbortSignal): Promise<ToolResult> {
      throwIfAborted(signal);
      const { query, max_results = 5, source, format = "text" } = SearchIndexSchema.parse(args);
      const effectiveQuery = rewriteQuery(query) || query;
      const hits = await knowledgeIndex.search(effectiveQuery, max_results, { source, embed, signal });

      const payload = buildIndexHitJson(query, hits);
      if (format === "json") {
        return textResult(formatToolResult(payload, "json"), payload);
      }

      if (hits.length === 0) {
        return textResult(
          `No knowledge-index chunks matched "${query}". Use ingest_document or index_url to add content first.`,
          payload,
        );
      }

      const lines = hits.map((hit: KnowledgeChunkHit, index: number) => {
        const excerpt = hit.text.length > 400 ? `${hit.text.slice(0, 400)}…` : hit.text;
        return `${index + 1}. [Source ${index + 1}] "${hit.title}" (${hit.source})\n   match=${hit.matchedBy} score=${hit.score.toFixed(4)} chunk=${hit.chunkIndex}\n   ${excerpt}`;
      });
      const sources = hits
        .map((hit: KnowledgeChunkHit, index: number) => `Source ${index + 1}: ${hit.source} — ${hit.title}`)
        .join("\n");
      // Indexed documents often come from the web, so hits and their titles/sources are untrusted too.
      return textResult(
        `Knowledge index hits for "${query}":\n\n${wrapUntrusted(`${lines.join("\n\n")}\n\nSources:\n${sources}`)}`,
        payload,
      );
    },

    async list_index(args: unknown): Promise<ToolResult> {
      const { limit = 50 } = ListIndexSchema.parse(args ?? {});

      const docs = knowledgeIndex.listDocs(limit);
      const stats = knowledgeIndex.getStats();
      const payload = {
        untrustedContentNotice: UNTRUSTED_NOTICE,
        docCount: stats.docCount,
        chunkCount: stats.chunkCount,
        vectorCount: stats.vectorCount,
        documents: docs.map((doc) => ({
          id: doc.id,
          title: doc.title,
          source: doc.source,
          category: doc.category,
          chunkCount: doc.chunkCount,
          timestamp: doc.timestamp,
        })),
      };
      if (docs.length === 0) {
        return textResult("Knowledge index is empty. Use ingest_document or index_url to add content.", payload);
      }

      const lines = docs.map(
        (doc, index) =>
          `${index + 1}. ${doc.title} (${doc.source}) — ${doc.chunkCount} chunks, ${doc.category}, id=${doc.id}`,
      );
      return textResult(
        `Knowledge index: ${stats.docCount} docs, ${stats.chunkCount} chunks, ${stats.vectorCount} vectors\n\n${wrapUntrusted(lines.join("\n"))}`,
        payload,
      );
    },

    async find_related(args: unknown): Promise<ToolResult> {
      const { entity, limit = 10 } = FindRelatedSchema.parse(args);
      const docs = entityGraph.docsForEntity(entity, limit);
      const neighbors = entityGraph.relatedEntities(entity, limit);
      const payload = {
        untrustedContentNotice: UNTRUSTED_NOTICE,
        entity,
        documents: docs.map((doc) => ({
          docId: doc.docId,
          title: doc.title,
          source: doc.source,
          count: doc.count,
        })),
        relatedEntities: neighbors.map((neighbor) => ({
          name: neighbor.name,
          cooccurrence: neighbor.cooccurrence,
        })),
      };

      if (docs.length === 0 && neighbors.length === 0) {
        return textResult(
          `No graph links found for entity "${entity}". Ingest documents first with ingest_document or index_url.`,
          payload,
        );
      }

      const bodyLines: string[] = [];
      if (docs.length > 0) {
        bodyLines.push("Documents:");
        docs.forEach((doc, index) => {
          bodyLines.push(`  ${index + 1}. ${doc.title} (${doc.source}) — mentions=${doc.count}`);
        });
      }
      if (neighbors.length > 0) {
        if (bodyLines.length > 0) bodyLines.push("");
        bodyLines.push("Related entities:");
        neighbors.forEach((neighbor, index) => {
          bodyLines.push(`  ${index + 1}. ${neighbor.name} — cooccurrence=${neighbor.cooccurrence}`);
        });
      }
      return textResult(`Entity graph for "${entity}":\n\n${wrapUntrusted(bodyLines.join("\n"))}`, payload);
    },

    async forget_document(args: unknown): Promise<ToolResult> {
      const { id, source } = ForgetDocumentSchema.parse(args);
      const targetDoc = id !== undefined ? knowledgeIndex.getDoc(id) : knowledgeIndex.findDocBySource(source as string);
      if (!targetDoc) {
        const ref = id ?? source ?? "";
        return {
          content: [
            { type: "text", text: `No indexed document found for ${id !== undefined ? `id ${ref}` : `source ${ref}`}` },
          ],
          structuredContent: { ...(id !== undefined ? { id } : { source }), deleted: false },
          isError: true,
        };
      }
      const deleted = knowledgeIndex.deleteDoc(targetDoc.id);
      entityGraph.deleteDocument(targetDoc.id);
      return textResult(`Deleted document "${targetDoc.title}" (id=${targetDoc.id})`, {
        id: targetDoc.id,
        source: targetDoc.source,
        deleted,
      });
    },
  };
}
