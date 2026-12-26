#!/usr/bin/env node
import { collectDiagnostics, type DiagnosticReport } from "./runtime/doctor.js";
import { isMainModule } from "./runtime/main-module.js";

interface CliOptions {
  diagnose?: () => Promise<DiagnosticReport>;
  startServer?: () => void | Promise<void>;
  stdout?: (text: string) => void;
  stderr?: (text: string) => void;
  recover?: (args: string[], io: { stdout: (text: string) => void; stderr: (text: string) => void }) => Promise<number>;
}

/** Dispatch before importing the server: diagnostics must not initialize its resources. */
export async function runCli(args: string[], options: CliOptions = {}): Promise<number> {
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
  if (args.length === 0) {
    try {
      await (
        options.startServer ??
        (async () => {
          (await import("./index.js")).startLocalServer();
        })
      )();
      return 0;
    } catch {
      stderr("Search Memory MCP could not start. Run search-memory-mcp --doctor for installation diagnostics.\n");
      return 1;
    }
  }

  if (args[0] === "backup" || args[0] === "restore") {
    try {
      const recover = options.recover ?? (await import("./runtime/recovery-cli.js")).runRecoveryCli;
      return await recover(args, { stdout, stderr });
    } catch {
      stderr("Database recovery could not run. Use search-memory-mcp --doctor to diagnose the installation.\n");
      return 1;
    }
  }

  if (
    !args.includes("--doctor") ||
    args.some((arg) => arg !== "--doctor" && arg !== "--json") ||
    new Set(args).size !== args.length
  ) {
    stderr(
      "Usage: search-memory-mcp [--doctor [--json]] or search-memory-mcp <backup|restore> --source <file> --destination <new-file> --source-stopped [--json]\n",
    );
    return 2;
  }

  try {
    const report = await (options.diagnose ?? collectDiagnostics)();
    if (args.includes("--json")) {
      stdout(`${JSON.stringify(report)}\n`);
    } else {
      const lines = [
        `Search Memory MCP ${report.version} installation diagnostics`,
        `Node ${report.nodeVersion} / ${report.platform} ${report.arch}`,
      ];
      for (const check of report.checks) {
        lines.push(`[${check.status.toUpperCase()}] ${check.id}: ${check.message}`);
        for (const fix of check.remediation ?? []) lines.push(`  ${fix}`);
      }
      lines.push(report.ok ? "Required installation checks passed." : "Required installation checks failed.");
      stdout(`${lines.join("\n")}\n`);
    }
    return report.ok ? 0 : 1;
  } catch {
    stderr("Installation diagnostics could not run. Reinstall dependencies with npm ci under Node 24.\n");
    return 1;
  }
}

if (isMainModule(import.meta.url, process.argv[1])) {
  process.exitCode = await runCli(process.argv.slice(2));
}
