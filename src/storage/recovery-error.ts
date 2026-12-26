const messages = {
  confirmation_required: "Stop source clients, drain pending indexing, and explicitly acknowledge --source-stopped.",
  invalid_source: "The source must be an existing regular SQLite database file.",
  ambiguous_source:
    "The source has multiple hard links, so its SQLite WAL pathname is ambiguous. Use an independent single-link database file.",
  invalid_database: "SQLite integrity or foreign-key validation failed; no snapshot was published.",
  unsupported_schema: "The source does not match the current local application schema; no migrations were applied.",
  vector_unavailable: "The native vector extension required to validate this database is unavailable.",
  destination_exists: "The destination or a matching SQLite sidecar already exists; nothing was overwritten.",
  unsafe_destination: "A SQLite journal, WAL or shared-memory pathname cannot be a snapshot destination.",
  publication_failed:
    "Could not publish the verified copy. Use a trusted writable local directory on a filesystem that supports hard links.",
  cancelled: "Recovery was cancelled before publishing a completed snapshot.",
  operation_failed: "Could not create or publish a verified snapshot; no existing destination was overwritten.",
} as const;

export type RecoveryErrorCode = keyof typeof messages;
export class RecoveryError extends Error {
  constructor(
    public readonly code: RecoveryErrorCode,
    public readonly warnings: string[] = [],
  ) {
    super(messages[code]);
    this.name = "RecoveryError";
  }
}
