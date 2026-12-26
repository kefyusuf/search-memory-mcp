# Local backup and recovery

The supported CLI creates a verified standalone SQLite copy at a **new pathname**. It does not replace an active database, edit MCP client configuration, run migrations, restore PostgreSQL authority, or provide a tenant-filtered export. Source-build commands are available before the next npm release includes this feature.

## Run from a source build

1. Finish pending ingests/embeddings and stop application writers, preferably by gracefully stopping all clients that use the source. The existing [rehearsal](sqlite-backup-restore.md) explains why SQLite page consistency alone does not make separate application transactions atomic.
2. Locate the actual `CACHE_DB_PATH`. The CLI requires an explicit source and destination; it never uses the environment's database path as a default.
3. Choose a trusted existing destination directory on a local filesystem that supports hard links (for example NTFS, ext4 or APFS). The destination file and its matching `-wal`, `-shm`, `-journal` paths must not exist, even as empty files or dangling links.

```bash
npm run build
mkdir backups
mkdir recovered
node build/cli.js backup --source ./data/websearch_cache.db --destination ./backups/snapshot.db --source-stopped --json
node build/cli.js restore --source ./backups/snapshot.db --destination ./recovered/websearch_cache.db --source-stopped --json
```

Use the actual database pathname in place of the example. After installing a release that includes this feature, the equivalent command is `search-memory-mcp backup ...` or `search-memory-mcp restore ...`. For a matching Docker image, override its command with `node build/cli.js backup ...` and mount the source/destination directories explicitly; retain the original data volume.

`--source-stopped` is the operator's acknowledgement that application writes and pending indexing are quiescent. The CLI cannot inspect or stop other client processes. It is not a live application checkpoint or a production recovery sign-off.

## Safety and publication

- The source is opened through SQLite with `readonly: true`, `fileMustExist: true` and query-only mode. No application writes, migrations or cache-repair code run on it. SQLite may manage WAL shared-memory bookkeeping while reading; this is not a zero-filesystem-metadata-access promise.
- The existing Online Backup API includes committed WAL pages. Copying only an active `.db` file is not an equivalent backup. Do not detach, delete or rename hot journals to make a source appear readable.
- A private `.search-memory-recovery-*` directory is created next to the destination. The copy is normalized to a standalone DELETE-journal file and checked for current local schema version/required columns, bounded SQLite integrity and foreign-key consistency. Native vector tables require the installed vector extension to load successfully.
- The completed copy is file-synced and published using an exclusive hard link. Publication cannot replace a file that appeared after the preliminary checks. Unsupported hard-link operations fail without a non-atomic copy fallback. Journal-suffix destinations are refused.
- Source symlinks are resolved to their real pathname. A source with multiple hard links is rejected because different names can select different WAL/journal files. Resolve that ambiguity with the original stopped application and its matching journals; use an already verified standalone single-link snapshot rather than copying an active main file alone.
- After publication, the complete destination is retained. The CLI never tries to roll it back or remove it. Directory sync is attempted separately and reported as `directorySynced`; platforms that cannot confirm it return the `directory_sync_unavailable` warning rather than claiming full directory durability.
- Normal failure/cancellation removes only this operation's private staging directory. An abrupt process exit or power loss can leave a private orphan directory. Before publication there is no final file; after publication the file is complete, but a leftover staging hard link may need operator inspection/cleanup before a later restore. Never bulk-delete staging directories while another recovery is running.

The target directory must be trusted against concurrent filesystem manipulation. This workflow does not claim protection against an administrator or another process with the same filesystem authority editing the inputs. Once verified, inspect representative queries in the new database and explicitly choose when to point the client at it; preserve the original database.

## Contents, compatibility and privacy

The physical snapshot includes **all tables and scopes in the file**: notes/metadata, documents/chunks/FTS indexes, persisted vectors/model identities, graph links and disposable cache entries. It can include hosted SQLite rows if the file contains them; filesystem access to the complete database is required. This CLI is not exposed as a tenant-facing MCP tool.

Model weights/Hugging Face caches, browser executables, original ingested files outside SQLite, `.env`/client configuration, and hosted PostgreSQL membership/audit/authority are not included. The command does not contact providers, initialize models or download artifacts. Matching model manifests/embedding identities and native extension compatibility still matter when the restored application resumes inference.

Only the current `LOCAL_SCHEMA_VERSION` and required application columns are accepted. Older/newer schemas and arbitrary SQLite files are rejected; no automatic migration is performed. Cross-version/model upgrade recovery is not qualified by this workflow. Keep a compatible application/runtime available when retaining backups.

Backups contain sensitive user data and are **not encrypted**. POSIX snapshots receive mode `0600` within a private staging directory. On Windows, destination-directory ACLs remain the operator's responsibility; POSIX mode bits are not an ACL guarantee. Keep backups in a restricted directory and manage retention explicitly. `forget`, `forget_document`, `clear_cache` and deletion in the active application do not erase an older independent snapshot, which may retain information that was later deleted.

## Reports and exit codes

`--json` emits one versioned report without user data, supplied pathnames or raw exception details. Successful reports include `schemaVersion: 1`, `operation`, `ok`, `databaseSchemaVersion`, `bytes`, `directorySynced` and warning identifiers. Failure reports include a stable error code/message and warnings.

- `0`: a complete verified copy was published (inspect warnings).
- `1`: validation, filesystem or publication failed.
- `2`: invalid arguments, missing source/destination arguments or missing quiescence acknowledgement; no storage operation runs.
- `130`: cooperative cancellation before publication. Cancellation after the commit point may still return the completed successful snapshot.

`source_close_failed` or `staging_cleanup_failed` warnings need operator inspection; raw diagnostic details and paths are intentionally not echoed. Signal handling is cooperative and does not promise immediate interruption of a synchronous integrity check.

## Verification and sources

Tests use only owned temporary data and cover committed WAL state, notes/document/chunk/vector/entity round-trips, independent writes, source/destination aliases and journal collisions, corrupted/future schemas, foreign-key failures, racing targets, cancellation and abrupt process exit. The existing MCP smoke command also exercises the compiled recovery CLI in source builds and candidate containers.

The implementation reuses the [SQLite Online Backup API](https://www.sqlite.org/backup.html), the [better-sqlite3 backup interface](https://github.com/WiseLibs/better-sqlite3/blob/master/docs/api.md#backupdestination-options---promise), and the project's existing integrity/schema helpers. SQLite documents [journal pairing and multiple-link hazards](https://www.sqlite.org/howtocorrupt.html). Physical power-loss recovery, remote filesystem behavior and real hosted operations remain distinct qualification work under the existing [release gates](release-gates.md).
