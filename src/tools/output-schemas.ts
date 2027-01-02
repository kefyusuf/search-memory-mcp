import { PROVIDER_PHASE_FIELDS } from "../runtime/provider-timing.js";
// JSON Schemas for tools that return structuredContent. Payload builders live in
// format/structured-output.ts and tools/status.ts; keep both in sync.

const searchResult = {
  type: "object",
  properties: {
    title: { type: "string" },
    url: { type: "string" },
    snippet: { type: "string" },
    source: { type: "string" },
    publishedAt: { type: "string", description: "Publication date YYYY-MM-DD when the source reports one" },
    semanticScore: { type: "number" },
    fusionScore: { type: "number" },
  },
  required: ["title", "url", "snippet", "source"],
};

/** Ranked results, or a deep-search answer with its sources. */
export const WEB_SEARCH_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    untrustedContentNotice: { type: "string" },
    query: { type: "string" },
    resultCount: { type: "number" },
    results: { type: "array", items: searchResult },
    meta: { type: "object", additionalProperties: { type: ["string", "number", "boolean"] } },
    answer: { type: "string" },
    providerAttempts: {
      type: "array",
      items: {
        type: "object",
        properties: {
          provider: { type: "string" },
          status: { type: "string", enum: ["ok", "empty", "error", "backoff", "deferred"] },
          resultCount: { type: "number" },
          durationMs: { type: "number" },
          cachedEmpty: {
            type: "boolean",
            description: "A process-local exact empty-result reuse; no provider request",
          },
          requestedWaitMs: {
            type: "number",
            minimum: 0,
            description: "Requested upstream wait before an uncalled continuation; not a clean-empty result",
          },
          resumed: {
            type: "boolean",
            description: "A continuation segment of an earlier deferred provider invocation",
          },
          error: { type: "string" },
          phaseTimings: {
            type: "object",
            properties: {
              transportAttempts: { type: "integer", minimum: 0 },
              emptyRetries: {
                type: "integer",
                minimum: 0,
                description: "Clean-empty retry starts; transport hops are counted separately",
              },
              validationTimeouts: {
                type: "integer",
                minimum: 0,
                description: "URL prevalidation timer expiries; excludes caller and total-budget cancellation",
              },
              validationReuseHits: {
                type: "integer",
                minimum: 0,
                description: "Positive prevalidation reuse decisions, not HTTP successes",
              },
              extendedValidationReuseHits: {
                type: "integer",
                minimum: 0,
                description: "Reuse decisions at an observation age of at least ten and below thirty seconds",
              },
              fallbackDnsStarts: {
                type: "integer",
                minimum: 0,
                description: "Backup origin checks started while waiting for response headers",
              },
              fallbackDnsUses: {
                type: "integer",
                minimum: 0,
                description: "Backup origin checks joined, including pending or denied checks",
              },
              ddgDnsDeferrals: {
                type: "integer",
                minimum: 0,
                description: "DDG attempts moved behind Bing and Marginalia after paired validation timeouts",
              },
              recoveryTripsAvoided: {
                type: "integer",
                minimum: 0,
                description:
                  "Closed-circuit low-history successes that meet the former trip condition; not independent global recoveries",
              },
              ...Object.fromEntries(PROVIDER_PHASE_FIELDS.map((key) => [key, { type: "number", minimum: 0 }])),
            },
            required: ["transportAttempts"],
            additionalProperties: false,
          },
        },
        required: ["provider", "status", "resultCount", "durationMs"],
      },
    },
    sources: {
      type: "array",
      items: {
        type: "object",
        properties: { index: { type: "number" }, url: { type: "string" }, title: { type: "string" } },
        required: ["index", "url"],
      },
    },
  },
  required: ["query"],
};

export const RESEARCH_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    untrustedContentNotice: { type: "string" },
    query: { type: "string" },
    answer: { type: "string" },
    indexedCount: { type: "number" },
    sources: {
      type: "array",
      items: {
        type: "object",
        properties: {
          origin: { type: "string", enum: ["web", "local"] },
          url: { type: "string" },
          title: { type: "string" },
          status: {
            type: "string",
            enum: ["indexed", "already_indexed", "not_indexed", "fetch_failed", "rate_limited"],
          },
          publishedAt: { type: "string" },
          fetchedAt: { type: "string" },
        },
        required: ["origin", "url", "title", "status"],
      },
    },
  },
  required: ["query", "answer", "indexedCount", "sources"],
};

export const SEARCH_INDEX_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    untrustedContentNotice: { type: "string" },
    query: { type: "string" },
    hitCount: { type: "number" },
    hits: {
      type: "array",
      items: {
        type: "object",
        properties: {
          title: { type: "string" },
          source: { type: "string" },
          text: { type: "string" },
          chunkIndex: { type: "number" },
          score: { type: "number" },
          matchedBy: { type: "string" },
        },
        required: ["title", "source", "text", "chunkIndex", "score", "matchedBy"],
      },
    },
  },
  required: ["query", "hitCount", "hits"],
};

export const SERVER_STATUS_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    providers: {
      type: "array",
      items: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
    },
    cache: { type: "object" },
    knowledgeIndex: { type: "object" },
    memory: { type: "object" },
    entityGraph: { type: "object" },
    recentSearches: { type: "array", items: { type: "object" } },
    browser: { type: "string", enum: ["running", "idle"] },
    crosslingual: { type: "string", enum: ["enabled", "disabled"] },
    config: { type: "object" },
    uptime_seconds: { type: "number" },
  },
  required: ["providers", "config", "uptime_seconds"],
};

const memoryNoteSchema = {
  type: "object",
  properties: {
    id: { type: "string" },
    text: { type: "string" },
    topic: { type: "string" },
    tags: { type: "array", items: { type: "string" } },
    session: { type: "string" },
    timestamp: { type: "number" },
  },
  required: ["id", "text", "topic", "tags", "session", "timestamp"],
};

export const REMEMBER_OUTPUT_SCHEMA = memoryNoteSchema;

export const RECALL_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    totalCount: { type: "number" },
    sessions: { type: "number" },
    notes: { type: "array", items: memoryNoteSchema },
  },
  required: ["totalCount", "sessions", "notes"],
};

export const FORGET_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    id: { type: "string" },
    deleted: { type: "boolean" },
  },
  required: ["id", "deleted"],
};

export const INGEST_DOCUMENT_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    id: { type: "string" },
    title: { type: "string" },
    source: { type: "string" },
    category: { type: "string" },
    chunkCount: { type: "number" },
    entityCount: { type: "number" },
  },
  required: ["id", "title", "source", "category", "chunkCount", "entityCount"],
};

export const INDEX_URL_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    untrustedContentNotice: { type: "string" },
    id: { type: "string" },
    url: { type: "string" },
    title: { type: "string" },
    chunkCount: { type: "number" },
    entityCount: { type: "number" },
    alreadyIndexed: { type: "boolean" },
  },
  required: ["id", "url", "title", "chunkCount", "alreadyIndexed"],
};

export const LIST_INDEX_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    untrustedContentNotice: { type: "string" },
    docCount: { type: "number" },
    chunkCount: { type: "number" },
    vectorCount: { type: "number" },
    documents: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          title: { type: "string" },
          source: { type: "string" },
          category: { type: "string" },
          chunkCount: { type: "number" },
          timestamp: { type: "number" },
        },
        required: ["id", "title", "source", "category", "chunkCount", "timestamp"],
      },
    },
  },
  required: ["docCount", "chunkCount", "vectorCount", "documents"],
};

export const FIND_RELATED_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    untrustedContentNotice: { type: "string" },
    entity: { type: "string" },
    documents: {
      type: "array",
      items: {
        type: "object",
        properties: {
          docId: { type: "string" },
          title: { type: "string" },
          source: { type: "string" },
          count: { type: "number" },
        },
        required: ["docId", "title", "source", "count"],
      },
    },
    relatedEntities: {
      type: "array",
      items: {
        type: "object",
        properties: {
          name: { type: "string" },
          cooccurrence: { type: "number" },
        },
        required: ["name", "cooccurrence"],
      },
    },
  },
  required: ["entity", "documents", "relatedEntities"],
};

export const FORGET_DOCUMENT_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    id: { type: "string" },
    source: { type: "string" },
    deleted: { type: "boolean" },
  },
  required: ["deleted"],
};

export const CLEAR_CACHE_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    target: { type: "string", enum: ["cache", "memory", "all"] },
    clearedCache: { type: "boolean" },
    clearedMemoryNotes: { type: "number" },
  },
  required: ["target", "clearedCache", "clearedMemoryNotes"],
};
