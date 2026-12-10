import { monitorEventLoopDelay } from "node:perf_hooks";

type EventLoopMonitor = ReturnType<typeof monitorEventLoopDelay>;

const DURATION_BUCKETS_SEC = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30];
const MAX_DISTINCT_TOOL_LABELS = 64;

export type MetricsSources = {
  admissionSnapshot?: () => { activeGlobal: number; limitGlobal: number };
  embeddingQueueDepth?: () => number;
  postgresPoolStats?: () => { total: number; idle: number; waiting: number };
};

function escapeLabel(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n");
}

/**
 * Process-local Prometheus text-format metrics registry for hosted observability.
 * Tracks tool request counters, latency histogram, admission saturation,
 * embedding queue depth, Postgres pool gauges, and event-loop lag.
 */
export class MetricsRegistry {
  private readonly startedAt = Date.now();
  private readonly sources: MetricsSources;
  private readonly knownTools = new Set<string>();
  private readonly toolCounters = new Map<
    string,
    { tool: string; outcome: string; errorCode: string; count: number }
  >();
  private readonly durationCounts = new Array<number>(DURATION_BUCKETS_SEC.length + 1).fill(0);
  private durationSumSec = 0;
  private durationTotal = 0;
  private readonly loopMonitor: EventLoopMonitor | null;

  constructor(sources: MetricsSources = {}) {
    this.sources = sources;
    let monitor: EventLoopMonitor | null = null;
    try {
      monitor = monitorEventLoopDelay({ resolution: 20 });
      monitor.enable();
      // Never keep the Node.js event loop alive solely for telemetry sampling.
      (monitor as unknown as { unref?: () => void }).unref?.();
    } catch {
      monitor = null;
    }
    this.loopMonitor = monitor;
  }

  observeToolCall(tool: string, outcome: "ok" | "error", durationMs: number, errorCode = "none"): void {
    let safeTool = tool;
    if (!this.knownTools.has(tool)) {
      if (this.knownTools.size < MAX_DISTINCT_TOOL_LABELS) {
        this.knownTools.add(tool);
      } else {
        safeTool = "_other";
      }
    }
    const safeError = outcome === "ok" ? "none" : errorCode || "internal_error";
    const key = `${safeTool}\0${outcome}\0${safeError}`;
    const existing = this.toolCounters.get(key);
    if (existing) {
      existing.count += 1;
    } else {
      this.toolCounters.set(key, { tool: safeTool, outcome, errorCode: safeError, count: 1 });
    }

    const durationSec = Math.max(0, durationMs) / 1000;
    this.durationSumSec += durationSec;
    this.durationTotal += 1;
    for (let i = 0; i < DURATION_BUCKETS_SEC.length; i += 1) {
      if (durationSec <= DURATION_BUCKETS_SEC[i]) {
        this.durationCounts[i] += 1;
      }
    }
    this.durationCounts[DURATION_BUCKETS_SEC.length] += 1;
  }

  renderPrometheus(): string {
    const lines: string[] = [];

    lines.push("# HELP mcp_tool_requests_total Total hosted MCP tool calls by tool, outcome, and error code.");
    lines.push("# TYPE mcp_tool_requests_total counter");
    for (const entry of this.toolCounters.values()) {
      lines.push(
        `mcp_tool_requests_total{tool="${escapeLabel(entry.tool)}",outcome="${escapeLabel(entry.outcome)}",error_code="${escapeLabel(entry.errorCode)}"} ${entry.count}`,
      );
    }

    lines.push("# HELP mcp_tool_request_duration_seconds Hosted MCP tool call duration in seconds.");
    lines.push("# TYPE mcp_tool_request_duration_seconds histogram");
    for (let i = 0; i < DURATION_BUCKETS_SEC.length; i += 1) {
      lines.push(`mcp_tool_request_duration_seconds_bucket{le="${DURATION_BUCKETS_SEC[i]}"} ${this.durationCounts[i]}`);
    }
    lines.push(
      `mcp_tool_request_duration_seconds_bucket{le="+Inf"} ${this.durationCounts[DURATION_BUCKETS_SEC.length]}`,
    );
    lines.push(`mcp_tool_request_duration_seconds_sum ${this.durationSumSec.toFixed(6)}`);
    lines.push(`mcp_tool_request_duration_seconds_count ${this.durationTotal}`);

    if (this.sources.admissionSnapshot) {
      const snap = this.sources.admissionSnapshot();
      lines.push("# HELP mcp_admission_active_global Active hosted invocations in global admission bucket.");
      lines.push("# TYPE mcp_admission_active_global gauge");
      lines.push(`mcp_admission_active_global ${snap.activeGlobal}`);
      lines.push("# HELP mcp_admission_limit_global Configured global hosted concurrency limit.");
      lines.push("# TYPE mcp_admission_limit_global gauge");
      lines.push(`mcp_admission_limit_global ${snap.limitGlobal}`);
    }

    if (this.sources.embeddingQueueDepth) {
      lines.push("# HELP mcp_embedding_queue_depth Pending knowledge chunks waiting for background embedding.");
      lines.push("# TYPE mcp_embedding_queue_depth gauge");
      lines.push(`mcp_embedding_queue_depth ${this.sources.embeddingQueueDepth()}`);
    }

    if (this.sources.postgresPoolStats) {
      const pg = this.sources.postgresPoolStats();
      lines.push("# HELP mcp_postgres_pool_total Total clients in membership Postgres pool.");
      lines.push("# TYPE mcp_postgres_pool_total gauge");
      lines.push(`mcp_postgres_pool_total ${pg.total}`);
      lines.push("# HELP mcp_postgres_pool_idle Idle clients in membership Postgres pool.");
      lines.push("# TYPE mcp_postgres_pool_idle gauge");
      lines.push(`mcp_postgres_pool_idle ${pg.idle}`);
      lines.push("# HELP mcp_postgres_pool_waiting Queued callers waiting for a membership Postgres client.");
      lines.push("# TYPE mcp_postgres_pool_waiting gauge");
      lines.push(`mcp_postgres_pool_waiting ${pg.waiting}`);
    }

    const lagSec =
      this.loopMonitor && Number.isFinite(this.loopMonitor.mean) ? Math.max(0, this.loopMonitor.mean) / 1e9 : 0;
    lines.push("# HELP mcp_event_loop_lag_seconds Mean Node.js event loop delay in seconds.");
    lines.push("# TYPE mcp_event_loop_lag_seconds gauge");
    lines.push(`mcp_event_loop_lag_seconds ${lagSec.toFixed(6)}`);

    lines.push("# HELP mcp_process_uptime_seconds Process uptime in seconds.");
    lines.push("# TYPE mcp_process_uptime_seconds gauge");
    lines.push(`mcp_process_uptime_seconds ${((Date.now() - this.startedAt) / 1000).toFixed(3)}`);

    return `${lines.join("\n")}\n`;
  }

  close(): void {
    this.loopMonitor?.disable();
  }
}
