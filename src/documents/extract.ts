import { strFromU8, Unzip, UnzipInflate, UnzipPassThrough } from "fflate";
import { JSDOM } from "jsdom";
import TurndownService from "turndown";
import { extractText, getDocumentProxy, getMeta } from "unpdf";
import { removeHiddenElements, removeInvisibleCharacters } from "../security/untrusted.js";
import { normalizePublishedDate } from "./dates.js";

export type DocumentFormat = "pdf" | "docx" | "epub" | "html" | "text";

export type ExtractedDocument = {
  format: DocumentFormat;
  title?: string;
  /** Publication date (YYYY-MM-DD) from the document metadata, when present. */
  publishedAt?: string;
  text: string;
};

export type DocumentInput = {
  data: Uint8Array;
  filename?: string;
  contentType?: string;
};

export type ExtractionLimits = {
  /** Largest input accepted, in bytes. */
  maxBytes?: number;
  /** Largest total uncompressed size read from a DOCX/EPUB archive. */
  maxExpandedBytes?: number;
  /** Extracted text is cut to this many characters. */
  maxChars?: number;
  /** Maximum number of deduplicated EPUB spine chapters parsed. */
  maxEpubChapters?: number;
};

export class DocumentExtractionError extends Error {
  constructor(
    readonly code: "unsupported_format" | "too_large" | "invalid_document",
    message: string,
  ) {
    super(message);
    this.name = "DocumentExtractionError";
  }
}

const DEFAULT_LIMITS: Required<ExtractionLimits> = {
  maxBytes: 25 * 1024 * 1024,
  maxExpandedBytes: 100 * 1024 * 1024,
  maxChars: 2_000_000,
  maxEpubChapters: 200,
};

const STREAM_CHUNK_BYTES = 16 * 1024;
const MAX_ARCHIVE_ENTRIES = 5_000;
const SKIPPED_ARCHIVE_ASSET =
  /(?:^word\/media\/|\.(?:png|jpe?g|gif|webp|bmp|ico|svg|ttf|otf|woff2?|eot|mp3|mp4|m4a|ogg|wav|webm|avi|mov|css|js|pdf|zip)$)/i;

const WORD_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const DC_NS = "http://purl.org/dc/elements/1.1/";
const TEXT_EXTENSIONS = /\.(txt|md|markdown|csv|json|log|rst)$/i;
const HTML_EXTENSIONS = /\.(html?|xhtml)$/i;

/** Extracts readable text from PDF, DOCX, EPUB, HTML or plain-text bytes. */
export async function extractDocument(input: DocumentInput, limits: ExtractionLimits = {}): Promise<ExtractedDocument> {
  const { maxBytes, maxExpandedBytes, maxChars, maxEpubChapters } = { ...DEFAULT_LIMITS, ...limits };
  if (input.data.byteLength > maxBytes) {
    throw new DocumentExtractionError("too_large", `Document is larger than ${maxBytes} bytes.`);
  }

  const result = await extractByFormat(input, { maxExpandedBytes, maxChars, maxEpubChapters });
  const text = normalizeText(removeInvisibleCharacters(result.text)).slice(0, maxChars);
  const title = result.title ? removeInvisibleCharacters(result.title).trim() || undefined : undefined;
  return {
    format: result.format,
    ...(title ? { title } : {}),
    ...(result.publishedAt ? { publishedAt: result.publishedAt } : {}),
    text,
  };
}

async function extractByFormat(
  input: DocumentInput,
  limits: { maxExpandedBytes: number; maxChars: number; maxEpubChapters: number },
): Promise<ExtractedDocument> {
  const { data, filename = "", contentType = "" } = input;
  if (startsWith(data, "%PDF-")) return extractPdf(data);
  if (startsWith(data, "PK\u0003\u0004")) return extractArchive(data, limits);
  if (/html/i.test(contentType) || HTML_EXTENSIONS.test(filename)) return extractHtml(strFromU8(data));
  if (/^text\//i.test(contentType) || /json/i.test(contentType) || TEXT_EXTENSIONS.test(filename)) {
    return { format: "text", text: strFromU8(data) };
  }
  throw new DocumentExtractionError("unsupported_format", "Supported formats: PDF, DOCX, EPUB, HTML and plain text.");
}

function startsWith(data: Uint8Array, signature: string): boolean {
  if (data.byteLength < signature.length) return false;
  for (let i = 0; i < signature.length; i++) {
    if (data[i] !== signature.charCodeAt(i)) return false;
  }
  return true;
}

function normalizeText(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

async function extractPdf(data: Uint8Array): Promise<ExtractedDocument> {
  let pdf: Awaited<ReturnType<typeof getDocumentProxy>> | null = null;
  try {
    // pdf.js may detach the buffer it is given; keep the caller's bytes intact.
    pdf = await getDocumentProxy(new Uint8Array(data));
    const [{ text }, meta] = await Promise.all([
      extractText(pdf, { mergePages: false }),
      getMeta(pdf).catch(() => ({ info: {} as Record<string, unknown> })),
    ]);
    const title = typeof meta.info?.Title === "string" && meta.info.Title.trim() ? meta.info.Title.trim() : undefined;
    const publishedAt =
      typeof meta.info?.CreationDate === "string" ? normalizePublishedDate(meta.info.CreationDate) : undefined;
    return {
      format: "pdf",
      ...(title !== undefined ? { title } : {}),
      ...(publishedAt !== undefined ? { publishedAt } : {}),
      text: (text as string[]).join("\n\n"),
    };
  } catch (error) {
    throw new DocumentExtractionError(
      "invalid_document",
      `Could not read PDF: ${error instanceof Error ? error.message : String(error)}`,
    );
  } finally {
    if (pdf) {
      await pdf.cleanup?.().catch(() => {
        /* best-effort pdf.js cleanup */
      });
      const maybeDestroyable = pdf as unknown as {
        destroy?: () => Promise<void>;
        loadingTask?: { destroy?: () => Promise<void> };
      };
      if (typeof maybeDestroyable.destroy === "function") {
        await maybeDestroyable.destroy().catch(() => {
          /* best-effort pdf.js destroy */
        });
      } else {
        await maybeDestroyable.loadingTask?.destroy?.().catch(() => {
          /* best-effort pdf.js loadingTask destroy */
        });
      }
    }
  }
}

function concatChunks(chunks: Uint8Array[], totalBytes: number): Uint8Array {
  if (chunks.length === 1) return chunks[0];
  const out = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/**
 * Streaming single-pass ZIP extraction that counts actual emitted bytes rather
 * than trusting central-directory/local-header `originalSize` fields. Aborts
 * fail-closed as soon as total expanded output exceeds `maxExpandedBytes`.
 */
function unzipArchiveSinglePass(data: Uint8Array, maxExpandedBytes: number): Record<string, Uint8Array> {
  const entries: Record<string, Uint8Array> = Object.create(null);
  let totalExpanded = 0;
  let entryCount = 0;
  let pendingEntries = 0;
  let fatalError: DocumentExtractionError | null = null;

  const unzipper = new Unzip((file) => {
    if (fatalError) return;
    entryCount += 1;
    if (entryCount > MAX_ARCHIVE_ENTRIES) {
      fatalError = new DocumentExtractionError(
        "too_large",
        `Archive contains more than ${MAX_ARCHIVE_ENTRIES} entries.`,
      );
      throw fatalError;
    }
    if (file.name.endsWith("/") || SKIPPED_ARCHIVE_ASSET.test(file.name)) {
      return;
    }

    const chunks: Uint8Array[] = [];
    let fileBytes = 0;
    pendingEntries += 1;

    file.ondata = (err, chunk, final) => {
      if (fatalError) return;
      if (err) {
        fatalError = new DocumentExtractionError("invalid_document", `Could not read archive: ${err.message}`);
        throw fatalError;
      }
      if (chunk && chunk.byteLength > 0) {
        totalExpanded += chunk.byteLength;
        if (totalExpanded > maxExpandedBytes) {
          fatalError = new DocumentExtractionError("too_large", `Archive expands beyond ${maxExpandedBytes} bytes.`);
          throw fatalError;
        }
        chunks.push(chunk);
        fileBytes += chunk.byteLength;
      }
      if (final) {
        entries[file.name] = concatChunks(chunks, fileBytes);
        pendingEntries -= 1;
      }
    };

    try {
      file.start();
    } catch (error) {
      if (error instanceof DocumentExtractionError) {
        fatalError = error;
        throw error;
      }
      fatalError = new DocumentExtractionError(
        "invalid_document",
        `Could not read archive: ${error instanceof Error ? error.message : String(error)}`,
      );
      throw fatalError;
    }
  });

  unzipper.register(UnzipPassThrough);
  unzipper.register(UnzipInflate);

  try {
    for (let offset = 0; offset < data.byteLength; offset += STREAM_CHUNK_BYTES) {
      if (fatalError) break;
      const end = Math.min(offset + STREAM_CHUNK_BYTES, data.byteLength);
      const isFinal = end === data.byteLength;
      unzipper.push(data.subarray(offset, end), isFinal);
    }
  } catch (error) {
    if (fatalError) throw fatalError;
    if (error instanceof DocumentExtractionError) throw error;
    throw new DocumentExtractionError(
      "invalid_document",
      `Could not read archive: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  if (fatalError) throw fatalError;
  if (entryCount === 0 || pendingEntries !== 0) {
    throw new DocumentExtractionError(
      "invalid_document",
      "Could not read archive: incomplete or malformed ZIP stream.",
    );
  }
  return entries;
}

function extractArchive(
  data: Uint8Array,
  limits: { maxExpandedBytes: number; maxChars: number; maxEpubChapters: number },
): ExtractedDocument {
  const entries = unzipArchiveSinglePass(data, limits.maxExpandedBytes);
  if (entries["word/document.xml"]) return extractDocxFromEntries(entries);
  if (entries.mimetype && strFromU8(entries.mimetype).trim() === "application/epub+zip") {
    return extractEpubFromEntries(entries, limits.maxChars, limits.maxEpubChapters);
  }
  throw new DocumentExtractionError("unsupported_format", "ZIP archive is not a DOCX or EPUB document.");
}

function withXmlDocument<T>(xml: string, fn: (document: Document) => T): T {
  const dom = new JSDOM(xml, { contentType: "text/xml" });
  try {
    return fn(dom.window.document);
  } finally {
    dom.window.close();
  }
}

function extractDocxFromEntries(entries: Record<string, Uint8Array>): ExtractedDocument {
  const paragraphs = withXmlDocument(strFromU8(entries["word/document.xml"]), (document) =>
    [...document.getElementsByTagNameNS(WORD_NS, "p")]
      .map((paragraph) =>
        [...paragraph.getElementsByTagNameNS(WORD_NS, "t")].map((node) => node.textContent ?? "").join(""),
      )
      .filter((text) => text.trim().length > 0),
  );
  const title = entries["docProps/core.xml"]
    ? withXmlDocument(
        strFromU8(entries["docProps/core.xml"]),
        (core) => core.getElementsByTagNameNS(DC_NS, "title")[0]?.textContent?.trim() || undefined,
      )
    : undefined;
  return { format: "docx", ...(title !== undefined ? { title } : {}), text: paragraphs.join("\n\n") };
}

function resolvePath(base: string, href: string): string {
  const parts = [...base.split("/").slice(0, -1), ...decodeURIComponent(href.split("#")[0]).split("/")];
  const resolved: string[] = [];
  for (const part of parts) {
    if (part === "..") resolved.pop();
    else if (part && part !== ".") resolved.push(part);
  }
  return resolved.join("/");
}

function extractEpubFromEntries(
  entries: Record<string, Uint8Array>,
  maxChars: number,
  maxEpubChapters: number,
): ExtractedDocument {
  const container = entries["META-INF/container.xml"];
  const opfPath = container
    ? withXmlDocument(strFromU8(container), (doc) => doc.getElementsByTagName("rootfile")[0]?.getAttribute("full-path"))
    : null;
  if (!opfPath) throw new DocumentExtractionError("invalid_document", "EPUB has no package document.");

  const opfData = entries[opfPath];
  if (!opfData) throw new DocumentExtractionError("invalid_document", "EPUB package document is missing.");

  const { title, chapterPaths } = withXmlDocument(strFromU8(opfData), (opf) => {
    const docTitle = opf.getElementsByTagNameNS(DC_NS, "title")[0]?.textContent?.trim() || undefined;
    const manifest = new Map(
      [...opf.getElementsByTagName("item")].map((item) => [item.getAttribute("id"), item.getAttribute("href")]),
    );
    const seen = new Set<string>();
    const uniquePaths: string[] = [];
    for (const ref of opf.getElementsByTagName("itemref")) {
      const href = manifest.get(ref.getAttribute("idref"));
      if (!href) continue;
      const resolved = resolvePath(opfPath, href);
      if (seen.has(resolved)) continue;
      seen.add(resolved);
      uniquePaths.push(resolved);
      if (uniquePaths.length >= maxEpubChapters) break;
    }
    return { title: docTitle, chapterPaths: uniquePaths };
  });

  const sections: string[] = [];
  let totalChars = 0;
  for (const path of chapterPaths) {
    const raw = entries[path];
    if (!raw) continue;
    const chapterText = htmlToMarkdown(strFromU8(raw)).text;
    if (!chapterText) continue;
    sections.push(chapterText);
    totalChars += chapterText.length + 2;
    if (totalChars >= maxChars) break;
  }
  return { format: "epub", ...(title !== undefined ? { title } : {}), text: sections.join("\n\n") };
}

function htmlToMarkdown(html: string): { title?: string; text: string } {
  const dom = new JSDOM(html);
  try {
    const { document } = dom.window;
    removeHiddenElements(document);
    document.querySelectorAll("script, style, noscript").forEach((node) => {
      node.remove();
    });
    const title = removeInvisibleCharacters(document.title).trim() || undefined;
    const turndown = new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced" });
    return {
      ...(title !== undefined ? { title } : {}),
      text: removeInvisibleCharacters(turndown.turndown(document.body?.innerHTML ?? "")),
    };
  } finally {
    dom.window.close();
  }
}

function extractHtml(html: string): ExtractedDocument {
  const { title, text } = htmlToMarkdown(html);
  return title ? { format: "html", title, text } : { format: "html", text };
}
