import type { BrowserContext, CDPSession, Page } from "playwright";

/**
 * A byte budget for the final main-frame Chromium Document response only.
 * It does NOT cap Chromium's renderer memory or subresource downloads.
 * Keep this interception page-scoped and use only with a guarded context.
 */
export type DocumentBudgetFailure = "oversize" | "interception_failed";

type Header = { name: string; value: string };
type PausedResponse = {
  requestId: string;
  frameId?: string;
  resourceType: string;
  responseStatusCode?: number;
  responseHeaders?: Header[];
};
type DocumentData = { body: Buffer; url?: string };

const READ_CHUNK_BYTES = 64 * 1024;
const MAX_READS = 8192;
const IO_READ_TIMEOUT_MS = 15_000;
// Bounded cleanup: protocol sends other than IO.read can also stall.
const CDP_SETTLE_TIMEOUT_MS = 15_000;
const OMIT_REPLAY_HEADERS = new Set([
  "content-length",
  "transfer-encoding",
  "content-encoding",
  "content-md5",
  "digest",
  "etag",
  "content-range",
  "accept-ranges",
]);

function isRedirect(code: number): boolean {
  return code >= 300 && code < 400;
}

/**
 * CDP IO.read returns either base64 for binary chunks or a Unicode string
 * representing a UTF-8 chunk. Count UTF-8 octets (not JS string length).
 * Fail closed if a plain chunk includes replacement characters or malformed
 * surrogate sequences, because its original bytes cannot be proven intact.
 * A legacy/non-UTF-8 body must arrive as base64 to be accepted byte-for-byte.
 */
function decodeChunk(result: { data: string; base64Encoded?: boolean }): Buffer {
  if (result.base64Encoded) {
    if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(result.data)) {
      throw new Error("Invalid CDP base64 response chunk");
    }
    return Buffer.from(result.data, "base64");
  }
  const bytes = Buffer.from(result.data, "utf8");
  if (result.data.includes("\uFFFD") || bytes.toString("utf8") !== result.data) {
    throw new Error("CDP text chunk cannot be round-tripped as UTF-8");
  }
  return bytes;
}

function safeReplayHeaders(original: Header[] | undefined, length: number): Header[] {
  if (!original) throw new Error("CDP omitted response headers");
  const headers: Header[] = [];
  for (const { name, value } of original) {
    if (!name || /[^!#$%&'*+.^_`|~0-9a-zA-Z-]/.test(name) || /[\r\n]/.test(value)) {
      throw new Error("Invalid CDP response header");
    }
    if (!OMIT_REPLAY_HEADERS.has(name.toLowerCase())) headers.push({ name, value });
  }
  headers.push({ name: "content-length", value: String(length) });
  return headers;
}

async function withDeadline<T>(operation: Promise<T>, label: string, ms: number): Promise<T> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(() => reject(new Error(`CDP ${label} stalled`)), ms);
        timeout.unref?.();
      }),
    ]);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

async function readWithDeadline(
  session: CDPSession,
  handle: string,
): Promise<{
  data: string;
  base64Encoded?: boolean;
  eof?: boolean;
}> {
  return withDeadline(session.send("IO.read", { handle, size: READ_CHUNK_BYTES }), "IO.read", IO_READ_TIMEOUT_MS);
}

export type BoundedDocumentInterceptor = {
  /** Defined only after a complete, in-budget body was re-fulfilled. */
  captured(): DocumentData | null;
  terminal(): DocumentBudgetFailure | null;
  /** Discard an earlier successful document before a second navigation attempt. */
  resetForNavigation(): void;
  /** Called after navigation settles; drains current asynchronous CDP handlers. */
  settle(): Promise<void>;
  /** Disables only this page's CDP interception and detaches its session. */
  close(): Promise<void>;
};

/** Installs response-stage interception before page.goto(). */
async function failPausedRequest(
  session: CDPSession,
  requestId: string,
  errorReason: "BlockedByClient" | "Failed",
): Promise<void> {
  await withDeadline(
    session.send("Fetch.failRequest", { requestId, errorReason }),
    "Fetch.failRequest",
    CDP_SETTLE_TIMEOUT_MS,
  ).catch(() => {
    /* best-effort failRequest when CDP target is already closing */
  });
}

async function readBoundedCdpStream(
  session: CDPSession,
  handle: string,
  maxBytes: number,
): Promise<{ kind: "ok"; body: Buffer } | { kind: "oversize" }> {
  let total = 0;
  const chunks: Buffer[] = [];
  let eof = false;
  for (let reads = 0; reads < MAX_READS; reads++) {
    const result = await readWithDeadline(session, handle);
    if (typeof result?.data !== "string") throw new Error("Invalid CDP IO.read result");
    const chunk = decodeChunk(result);
    total += chunk.byteLength;
    if (total > maxBytes) {
      return { kind: "oversize" };
    }
    chunks.push(chunk);
    if (result.eof) {
      eof = true;
      break;
    }
  }
  if (!eof) throw new Error("CDP stream did not reach EOF");
  return { kind: "ok", body: Buffer.concat(chunks, total) };
}

export async function interceptBoundedMainDocument(
  context: BrowserContext,
  page: Page,
  maxBytes: number,
): Promise<BoundedDocumentInterceptor> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new Error("Invalid document byte budget");
  const sessionCreation = context.newCDPSession(page);
  let session: CDPSession;
  try {
    session = await withDeadline(sessionCreation, "newCDPSession", CDP_SETTLE_TIMEOUT_MS);
  } catch (error) {
    // A timed-out Playwright operation may still create a session later.
    // Reclaim that late result rather than leaving an untracked CDP session.
    // A broken browser connection can make detach impossible: best effort.
    void sessionCreation.then(
      (lateSession) =>
        withDeadline(lateSession.detach(), "late session detach", CDP_SETTLE_TIMEOUT_MS).catch(() => {
          /* best-effort late session detach */
        }),
      () => {
        /* ignore creation rejection already rethrown above */
      },
    );
    throw error;
  }
  let enabled = false;
  let disposed = false;
  let failure: DocumentBudgetFailure | null = null;
  let document: DocumentData | null = null;
  const pending = new Set<Promise<void>>();
  try {
    const frames = await withDeadline(session.send("Page.getFrameTree"), "Page.getFrameTree", CDP_SETTLE_TIMEOUT_MS);
    const mainFrameId = frames?.frameTree?.frame?.id as string | undefined;
    if (!mainFrameId) throw new Error("Cannot identify CDP main frame");

    async function handlePaused(event: PausedResponse): Promise<void> {
      let handle: string | undefined;
      try {
        if (disposed) return;
        const status = event.responseStatusCode;
        if (
          event.resourceType !== "Document" ||
          event.frameId !== mainFrameId ||
          (status !== undefined && isRedirect(status))
        ) {
          await withDeadline(
            session.send("Fetch.continueResponse", { requestId: event.requestId }),
            "Fetch.continueResponse",
            CDP_SETTLE_TIMEOUT_MS,
          );
          return;
        }
        // This is the main-frame final document. A malformed response cannot
        // bypass the cap via a follow-up reader/transport.
        document = null;
        if (!status || status < 100 || status > 599 || !event.responseHeaders) {
          throw new Error("Missing main-document response metadata");
        }
        handle = (
          await withDeadline(
            session.send("Fetch.takeResponseBodyAsStream", { requestId: event.requestId }),
            "Fetch.takeResponseBodyAsStream",
            CDP_SETTLE_TIMEOUT_MS,
          )
        ).stream;
        if (!handle) throw new Error("No CDP response stream");
        const streamResult = await readBoundedCdpStream(session, handle, maxBytes);
        if (streamResult.kind === "oversize") {
          failure ??= "oversize";
          await failPausedRequest(session, event.requestId, "BlockedByClient");
          return;
        }
        const body = streamResult.body;
        const responseHeaders = safeReplayHeaders(event.responseHeaders, body.byteLength);
        await withDeadline(
          session.send("Fetch.fulfillRequest", {
            requestId: event.requestId,
            responseCode: status,
            responseHeaders,
            body: body.toString("base64"),
          }),
          "Fetch.fulfillRequest",
          CDP_SETTLE_TIMEOUT_MS,
        );
        if (!failure) document = { body };
      } catch {
        failure ??= "interception_failed";
        document = null;
        await failPausedRequest(session, event.requestId, "Failed");
      } finally {
        if (handle) {
          try {
            await withDeadline(session.send("IO.close", { handle }), "IO.close", CDP_SETTLE_TIMEOUT_MS);
          } catch {
            // Stream cleanup is part of the fail-closed response boundary.
            failure ??= "interception_failed";
            document = null;
          }
        }
      }
    }

    session.on("Fetch.requestPaused", (event: unknown) => {
      const task = handlePaused(event as PausedResponse);
      pending.add(task);
      void task.finally(() => pending.delete(task));
    });
    await withDeadline(
      session.send("Fetch.enable", {
        patterns: [{ urlPattern: "*", requestStage: "Response" }],
      }),
      "Fetch.enable",
      CDP_SETTLE_TIMEOUT_MS,
    );
    enabled = true;
    return {
      captured: () => document,
      terminal: () => failure,
      resetForNavigation: () => {
        document = null;
      },
      settle: async () => {
        try {
          await withDeadline(Promise.allSettled([...pending]), "response settlement", CDP_SETTLE_TIMEOUT_MS);
        } catch {
          // Includes paused non-document requests or Fetch.failRequest/IO.close
          // that never settle; never convert this to a reader-eligible failure.
          failure ??= "interception_failed";
          document = null;
        }
      },
      close: async () => {
        if (disposed) return;
        disposed = true;
        let teardownFailed = false;
        if (enabled) {
          try {
            await withDeadline(session.send("Fetch.disable"), "Fetch.disable", CDP_SETTLE_TIMEOUT_MS);
          } catch {
            teardownFailed = true;
          }
        }
        try {
          await withDeadline(session.detach(), "session detach", CDP_SETTLE_TIMEOUT_MS);
        } catch {
          teardownFailed = true;
        }
        if (teardownFailed) {
          failure ??= "interception_failed";
          document = null;
        }
      },
    };
  } catch (error) {
    if (enabled)
      await withDeadline(session.send("Fetch.disable"), "Fetch.disable", CDP_SETTLE_TIMEOUT_MS).catch(() => {
        /* best-effort disable during setup error unwind */
      });
    await withDeadline(session.detach(), "session detach", CDP_SETTLE_TIMEOUT_MS).catch(() => {
      /* best-effort detach during setup error unwind */
    });
    throw error;
  }
}
