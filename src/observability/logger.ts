export type LogLevel = "debug" | "info" | "warn" | "error";

const LEVEL_RANK: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

function currentLogLevel(): LogLevel {
  const raw = (process.env.LOG_LEVEL ?? "").trim().toLowerCase();
  if (raw === "debug" || raw === "info" || raw === "warn" || raw === "error") {
    return raw;
  }
  return "info";
}

/**
 * Strips query parameters, fragments, and embedded userinfo from a URL before
 * logging so bearer tokens, API keys, and PII never leak into log sinks.
 */
export function redactUrl(raw: string): string {
  try {
    const parsed = new URL(raw);
    return `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
  } catch {
    return "[invalid-url]";
  }
}

/**
 * Writes a single-line structured JSON log record to stderr (never stdout,
 * preserving MCP stdio JSON-RPC framing).
 */
export function logEvent(level: LogLevel, event: string, fields: Record<string, unknown> = {}): void {
  if (LEVEL_RANK[level] < LEVEL_RANK[currentLogLevel()]) return;
  const record: Record<string, unknown> = {
    timestamp: new Date().toISOString(),
    level,
    event,
  };
  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined) {
      record[key] = value instanceof Error ? value.message : value;
    }
  }
  try {
    process.stderr.write(`${JSON.stringify(record)}\n`);
  } catch {
    /* ignore broken stderr pipe during shutdown */
  }
}
