import { constants as fsConstants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { extractDocument, type ExtractedDocument } from "./extract.js";

export type LocalFileErrorCode = "disabled" | "outside" | "hidden" | "not_found" | "not_a_file" | "too_large";

export class LocalFileError extends Error {
  constructor(
    readonly code: LocalFileErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "LocalFileError";
  }
}

export type LocalDocument = ExtractedDocument & { path: string };

const DEFAULT_MAX_BYTES = 25 * 1024 * 1024;
const READ_CHUNK_BYTES = 64 * 1024;

/** Parses INGEST_ALLOWED_DIRS: comma-separated directories, `~` meaning the home directory. */
export function parseAllowedDirs(raw: string | undefined, home: string = homedir()): string[] {
  return (raw ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => (entry === "~" ? home : entry.startsWith("~/") ? join(home, entry.slice(2)) : entry))
    .filter((entry) => {
      if (isAbsolute(entry)) return true;
      // A relative entry would anchor to the MCP client's arbitrary cwd
      // (Claude Desktop may start in System32) and authorize unintended dirs.
      console.error(`Ignoring relative INGEST_ALLOWED_DIRS entry ${JSON.stringify(entry)}; use an absolute path or ~.`);
      return false;
    })
    .map((entry) => resolve(entry));
}

function within(dir: string, target: string): string | null {
  const rel = relative(dir, target);
  return rel && !rel.startsWith("..") && !isAbsolute(rel) ? rel : null;
}

/**
 * Rejects colons in non-drive path segments (Windows NTFS Alternate Data Streams
 * such as `file.txt:stream` or `file.txt::$DATA`).
 */
function hasNonDriveColon(rawPath: string): boolean {
  const withoutDrive = rawPath.replace(/^[A-Za-z]:(?=[\\/]|$)/, "");
  return withoutDrive.includes(":");
}

/**
 * Reads a local file only when its real path (after symlinks) is inside an
 * allowed directory and no path segment below that directory is hidden.
 * Opens the resolved file once with O_RDONLY | O_NOFOLLOW and enforces size
 * bounds on the open descriptor to prevent symlink/size TOCTOU races.
 * Reading is disabled when no directory is allowed.
 */
export async function readLocalDocument(
  path: string,
  { allowedDirs, maxBytes = DEFAULT_MAX_BYTES }: { allowedDirs: string[]; maxBytes?: number },
): Promise<LocalDocument> {
  if (allowedDirs.length === 0) {
    throw new LocalFileError(
      "disabled",
      "Reading local files is disabled. Set INGEST_ALLOWED_DIRS to the directories that may be indexed.",
    );
  }

  if (hasNonDriveColon(path)) {
    throw new LocalFileError("outside", `${path} contains an unsupported alternate data stream or colon segment.`);
  }

  const realDirs = (await Promise.all(allowedDirs.map((dir) => realpath(dir).catch(() => null)))).filter(
    (dir): dir is string => dir !== null,
  );
  const requested = resolve(path);

  let real: string;
  try {
    real = await realpath(requested);
  } catch {
    const lexicallyInside = allowedDirs.some((dir) => within(resolve(dir), requested) !== null);
    throw lexicallyInside
      ? new LocalFileError("not_found", `File not found: ${path}`)
      : new LocalFileError("outside", `${path} is outside INGEST_ALLOWED_DIRS.`);
  }

  const rel = realDirs.map((dir) => within(dir, real)).find((value) => value !== null);
  if (!rel) {
    throw new LocalFileError("outside", `${path} is outside INGEST_ALLOWED_DIRS.`);
  }
  if (rel.split(sep).some((segment) => segment.startsWith("."))) {
    throw new LocalFileError("hidden", `${path} is a hidden file or inside a hidden folder; these are never read.`);
  }
  if (hasNonDriveColon(real)) {
    throw new LocalFileError("outside", `${path} contains an unsupported alternate data stream or colon segment.`);
  }

  const flags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0);
  let handle: Awaited<ReturnType<typeof open>>;
  try {
    handle = await open(real, flags);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === "ELOOP" || code === "EMLINK") {
      throw new LocalFileError("outside", `${path} changed to a symlink before opening.`);
    }
    if (code === "ENOENT") {
      throw new LocalFileError("not_found", `File not found: ${path}`);
    }
    if (code === "EISDIR") {
      throw new LocalFileError("not_a_file", `${path} is not a regular file.`);
    }
    // Windows rejects opening a directory with EPERM/EACCES instead of EISDIR.
    if (process.platform === "win32" && (code === "EPERM" || code === "EACCES")) {
      const info = await lstat(real).catch(() => null);
      if (info && !info.isFile()) {
        throw new LocalFileError("not_a_file", `${path} is not a regular file.`);
      }
    }
    throw error;
  }

  let data: Uint8Array;
  try {
    const info = await handle.stat();
    if (!info.isFile()) {
      throw new LocalFileError("not_a_file", `${path} is not a regular file.`);
    }
    if (info.size > maxBytes) {
      throw new LocalFileError("too_large", `${path} is larger than ${maxBytes} bytes.`);
    }

    const chunks: Buffer[] = [];
    let total = 0;
    const hardLimit = maxBytes + 1;
    while (total < hardLimit) {
      const toRead = Math.min(READ_CHUNK_BYTES, hardLimit - total);
      const buf = Buffer.allocUnsafe(toRead);
      const { bytesRead } = await handle.read(buf, 0, toRead, null);
      if (bytesRead === 0) break;
      total += bytesRead;
      if (total > maxBytes) {
        throw new LocalFileError("too_large", `${path} is larger than ${maxBytes} bytes.`);
      }
      chunks.push(bytesRead === toRead ? buf : buf.subarray(0, bytesRead));
    }
    data = new Uint8Array(Buffer.concat(chunks, total));
  } finally {
    await handle.close();
  }

  const document = await extractDocument({ data, filename: basename(real) }, { maxBytes });
  return { ...document, path: real };
}
