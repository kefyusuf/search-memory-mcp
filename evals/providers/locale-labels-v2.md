# Benchmark language labels and resolved-locale evidence — issue #270

The subsequent [#272 live refresh](locale-live-v2.md) exercises these corrected labels with exact version-2 receipts. The offline propagation checks below remain separate from live provider availability and upstream regional behavior.

## Corrected behavior

The versioned corpus uses fixture labels such as `en` and `tr`. Both provider benchmark runners previously passed them directly to the production detector-label resolver, which recognizes labels such as `eng` and `tur`. The ASCII query `SQLite WAL yedekleme belgeleri` with an explicit `tr` label therefore used the English heuristic fallback.

Benchmark-only label normalization now maps supported fixture languages to the existing detector labels before resolution. An explicit supported label wins over query heuristics. When the field is omitted, the existing production heuristic remains in use and is identified as such. No production detector, language heuristic, provider routing, Bing request or hosted gate is changed.

| Fixture language | Compatible detector label | Resolved market | Accept-Language           |
| ---------------- | ------------------------- | --------------- | ------------------------- |
| `en`             | `eng`, `eng_Latn`         | `en-US`         | `en-US,en;q=0.9`          |
| `tr`             | `tur`, `tur_Latn`         | `tr-TR`         | `tr-TR,tr;q=0.9,en;q=0.7` |
| `de`             | `deu`, `deu_Latn`         | `de-DE`         | `de-DE,de;q=0.9,en;q=0.7` |
| `fr`             | `fra`, `fra_Latn`         | `fr-FR`         | `fr-FR,fr;q=0.9,en;q=0.7` |
| `es`             | `spa`, `spa_Latn`         | `es-ES`         | `es-ES,es;q=0.9,en;q=0.7` |
| `it`             | `ita`, `ita_Latn`         | `it-IT`         | `it-IT,it;q=0.9,en;q=0.7` |
| `pt`             | `por`, `por_Latn`         | `pt-PT`         | `pt-PT,pt;q=0.9,en;q=0.7` |
| `nl`             | `nld`, `nld_Latn`         | `nl-NL`         | `nl-NL,nl;q=0.9,en;q=0.7` |

Labels are case-insensitive and surrounding whitespace is trimmed. This is a finite language-label contract, not arbitrary BCP 47 region selection: `en-US`, unsupported languages/scripts and explicitly empty labels are rejected. Omit `locale` to request heuristic resolution. All selected query labels are validated before **any** provider invocation, including when an invalid row follows a valid one. Errors never echo the rejected value, which may contain private data.

Both `runProviderBaseline` and the older `runProviderBenchmark` use the same normalization. Existing supported model-label inputs remain compatible. Provider calls receive only the resolved `market` and `acceptLanguage` fields, preserving their existing argument shape.

## Versioned metadata

New baseline output uses `evidenceVersion: 2`. Every attempt, including backoff rows, and every logical run records a sanitized `locale` object:

```json
{
  "language": "tr",
  "market": "tr-TR",
  "acceptLanguage": "tr-TR,tr;q=0.9,en;q=0.7",
  "source": "fixture"
}
```

`source` is `fixture` for explicit supported labels and `heuristic` when the field is absent. The CLI also prints query IDs with their resolved language/market/source; JSON retains the exact header value. Original query text, raw label strings, headers containing credentials, URLs and personal paths are not added to reports. The values describe the locale actually passed to the provider adapter; they do not prove that an upstream honors a market/header or returns content in that language. Bing's HTML adapter still omits its previously problematic `mkt` URL parameter.

Historical version-1 receipts under this directory are unchanged. They must not be retroactively interpreted as having honored two-letter labels. In particular, earlier English/Turkish **query** samples did not establish explicit regional-locale qualification. The fixed-English-header Bing parameter experiment remains separate evidence; it is unaffected by this benchmark-only correction.

## Verification and reproduction

```powershell
npm test -- src/__tests__/provider-benchmark-locale.test.ts src/__tests__/provider-benchmark.test.ts src/__tests__/provider-baseline.test.ts
npm run build
```

These tests use only fake providers. They compare the exact locale observed at the provider boundary with exported metadata, cover all eight supported languages in both runners, detector aliases, explicit-language precedence, omitted-label heuristics, fallback/repetition/backoff consistency and rejection before partial traffic. A regression also verifies that the production detector resolver retains its prior behavior. No live HTTP, paid API, model download or telemetry is required for this fix.

Future live runs still require the existing explicit bounded command, for example:

```powershell
$env:SEARCH_PROVIDERS = 'bing'
npm run benchmark:providers -- --live --max-requests 4 --concurrency 1 --limit 3 --repeats 1 --delay 1500 --mode isolated --json new-locale-aware-run.json evals/providers/baseline-v1.jsonl
```

This command is a reproduction option, **not** a live measurement performed for #270. Paid-provider credentials/approved caps, request/concurrency limits, output-file refusal and privacy rules remain in force. Language/header propagation verified offline is not multilingual relevance, regional availability or an SLA qualification.
