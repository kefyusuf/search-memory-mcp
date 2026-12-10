# Runtime Model Lifecycle & Embedding Compatibility (P1-05)

## 1. Immutable Model Artifact Identity

All runtime ML models are registered in [`src/cache/model-manifest.ts`](../src/cache/model-manifest.ts) (`MODEL_MANIFEST`). Each entry pins:

- **`repo`**: Hugging Face repository ID.
- **`revision`**: Immutable 40-character git commit SHA (never floating `main` at load time for registered defaults).
- **`task` & `role`**: Transformers.js pipeline task (`feature-extraction`, `zero-shot-classification`, `text-classification`, `translation`).
- **`requiredArtifacts`**: Required files verified at release qualification (`config.json`, `tokenizer.json`, and ONNX weights).
- **`embedding`** (for embedding models): Pooling (`mean`), normalization (`true`), and vector dimensionality (`384`).

### Maintainer-Approved Update Policy

1. A model repository or revision change MUST be proposed via PR modifying `src/cache/model-manifest.ts`.
2. Maintainer review verifies license compatibility (recording any CC-BY-4.0 attribution in `THIRD-PARTY-NOTICES.md`), pinned commit SHA, and artifact completeness.
3. Changing an embedding model or its pinned SHA automatically computes a new `embeddingIdentity` (`<repo>@<revision>:mean:norm:<dimensions>`), isolating persisted vector spaces.

## 2. Four-Stage Qualification Cadence

Deterministic unit CI never depends on live model weight downloads. Instead, qualification is separated into four distinct stages:

| Stage                             | What it verifies                                                                                             | When it runs                                        |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------ | --------------------------------------------------- |
| **1. Anonymous availability**     | Every pinned `repo@revision` + `requiredArtifacts` returns HTTP 200/3xx via `npm run check:models`           | CI (`ci.yml`) and pre-release                       |
| **2. Complete artifact download** | Full ONNX + tokenizer download into `HF_HOME` with zero missing shards                                       | Pre-release / Docker image warm-up                  |
| **3. Successful inference**       | Real embedding / intent / rerank / translation forward pass produces expected shape and finite scores        | Release qualification (manual / scheduled workflow) |
| **4. Warmed offline readiness**   | Restart with network disabled (`HF_HUB_OFFLINE=1` / no egress) serves inference solely from cached `HF_HOME` | Release qualification & hosted staging              |

## 3. Persisted Embedding Compatibility & Vector-Space Isolation

Both semantic-cache tables (`semantic_cache_metadata`, `vector_cache_fallback`) and knowledge chunks (`knowledge_chunks`) persist an `embedding_identity` column:

- **Strict identity matching**: `SQLiteVectorStore.search()` and `KnowledgeIndex.searchVector()` filter by the active `embeddingIdentity`. Even if two models share the same dimensionality (`384`), vectors from a different model or revision are **never** compared.
- **Legacy/unidentified rows**: Pre-existing rows created before `embedding_identity` existed default to `legacy:unidentified`.
  - In `SemanticCache`, legacy/unidentified entries are treated as cache misses and naturally overwritten on subsequent queries.
  - In `KnowledgeIndex`, original documents and tenant/workspace boundaries are **preserved intact**; FTS5 lexical search continues returning all documents, while vector similarity matches only chunks embedded under the active identity.
- **Upgrade, reindex, and rollback**:
  - Upgrading to a new embedding revision keeps all user notes and knowledge documents readable via FTS5 immediately.
  - Re-ingesting a document or running a background re-embed updates `knowledge_chunks.embedding_identity` atomically with `knowledge_chunks_vec`.
  - Rolling back to a previous revision immediately resumes matching vectors previously written under that revision's `embeddingIdentity` without data loss.
