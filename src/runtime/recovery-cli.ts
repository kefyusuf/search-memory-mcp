import { RecoveryError } from "../storage/recovery-error.js";
import type { RecoveryReport, RecoveryRequest } from "../storage/sqlite-recovery.js";

interface RecoveryCliOptions {
  recover?: (request: RecoveryRequest) => Promise<RecoveryReport>;
  stdout?: (text: string) => void;
  stderr?: (text: string) => void;
}

const usage =
  "Usage: search-memory-mcp <backup|restore> --source <file> --destination <new-file> --source-stopped [--json]\nStop source clients and drain pending indexing before acknowledging --source-stopped.\n";

export async function runRecoveryCli(args: string[], options: RecoveryCliOptions = {}): Promise<number> {
  const stdout =
    options.stdout ??
    ((text: string) => {
      process.stdout.write(text);
    });
  const stderr =
    options.stderr ??
    ((text: string) => {
      process.stderr.write(text);
    });
  const operation = args[0];
  const values = new Map<string, string>();
  const flags = new Set<string>();
  let valid = operation === "backup" || operation === "restore";
  for (let i = 1; i < args.length && valid; i++) {
    const arg = args[i] ?? "";
    if (arg === "--json" || arg === "--source-stopped") {
      if (flags.has(arg)) valid = false;
      flags.add(arg);
    } else if (arg === "--source" || arg === "--destination") {
      const value = args[++i];
      if (!value || value.startsWith("--") || values.has(arg)) valid = false;
      else values.set(arg, value);
    } else valid = false;
  }
  const source = values.get("--source");
  const destination = values.get("--destination");
  if (
    !valid ||
    !source ||
    !destination ||
    !flags.has("--source-stopped") ||
    (operation !== "backup" && operation !== "restore")
  ) {
    stderr(usage);
    return 2;
  }

  const controller = new AbortController();
  const interrupt = () => controller.abort();
  process.once("SIGINT", interrupt);
  try {
    const recover = options.recover ?? (await import("../storage/sqlite-recovery.js")).recoverDatabase;
    const report = await recover({ operation, source, destination, sourceStopped: true, signal: controller.signal });
    if (flags.has("--json")) stdout(`${JSON.stringify(report)}\n`);
    else {
      stdout(
        `Verified ${operation} published to the requested new destination (${report.bytes} bytes; database schema ${report.databaseSchemaVersion}).\n`,
      );
      for (const warning of report.warnings) stdout(`Warning: ${warning}\n`);
    }
    return 0;
  } catch (error) {
    const safe = error instanceof RecoveryError ? error : new RecoveryError("operation_failed");
    const report = {
      schemaVersion: 1,
      operation,
      ok: false,
      error: { code: safe.code, message: safe.message },
      warnings: safe.warnings,
    };
    if (flags.has("--json")) stdout(`${JSON.stringify(report)}\n`);
    else {
      stdout(`${safe.message}\n`);
      for (const warning of safe.warnings) stdout(`Warning: ${warning}\n`);
    }
    return safe.code === "cancelled" ? 130 : 1;
  } finally {
    process.removeListener("SIGINT", interrupt);
  }
}
