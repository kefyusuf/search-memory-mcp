/**
 * Immutable runtime model artifact manifest (P1-05, issue #208).
 *
 * Every runtime model is pinned to an explicit 40-character Hugging Face git
 * commit SHA and lists the required artifacts verified by release qualification.
 * Updating a revision requires maintainer review and re-qualification; changing
 * an embedding model or revision automatically isolates new vectors from
 * previously persisted ones via `embeddingIdentity`.
 */

export type ModelRole = "embedding" | "intent" | "rerank" | "lang-detect" | "translation";

export type ModelArtifactSpec = {
  readonly repo: string;
  readonly revision: string;
  readonly role: ModelRole;
  readonly task: string;
  readonly requiredArtifacts: readonly string[];
  readonly license: string;
  readonly embedding?: {
    readonly pooling: "mean";
    readonly normalize: true;
    readonly dimensions: number;
  };
};

export const LEGACY_EMBEDDING_IDENTITY = "legacy:unidentified";

export const MODEL_MANIFEST: readonly ModelArtifactSpec[] = Object.freeze([
  {
    repo: "Xenova/paraphrase-multilingual-MiniLM-L12-v2",
    revision: "2c4055b12046f11709e9df2c122e59ffbdc2f900",
    role: "embedding",
    task: "feature-extraction",
    requiredArtifacts: ["config.json", "tokenizer.json", "onnx/model.onnx"],
    license: "Apache-2.0",
    embedding: { pooling: "mean", normalize: true, dimensions: 384 },
  },
  {
    repo: "Xenova/nli-deberta-v3-xsmall",
    revision: "2a4f614a701367a02d51389039afc998faeda637",
    role: "intent",
    task: "zero-shot-classification",
    requiredArtifacts: ["config.json", "tokenizer.json", "onnx/model.onnx"],
    license: "Apache-2.0",
  },
  {
    repo: "Xenova/ms-marco-MiniLM-L-6-v2",
    revision: "a09144355adeed5f58c8ed011d209bf8ee5a1fec",
    role: "rerank",
    task: "text-classification",
    requiredArtifacts: ["config.json", "tokenizer.json", "onnx/model.onnx"],
    license: "Apache-2.0",
  },
  {
    repo: "onnx-community/language_detection-ONNX",
    revision: "859bc93be10a6f8ad4a070911a4caaa092cdcd2e",
    role: "lang-detect",
    task: "text-classification",
    requiredArtifacts: ["config.json", "tokenizer.json", "onnx/model.onnx"],
    license: "MIT",
  },
  {
    repo: "Xenova/opus-mt-tr-en",
    revision: "78247f41f354af036d24e6f0f8a3d02c6806f96e",
    role: "translation",
    task: "translation",
    requiredArtifacts: ["config.json", "tokenizer.json", "onnx/encoder_model.onnx", "onnx/decoder_model_merged.onnx"],
    license: "Apache-2.0",
  },
  {
    repo: "Xenova/opus-mt-de-en",
    revision: "399dfd68706739fffd503f876093e455ae268a06",
    role: "translation",
    task: "translation",
    requiredArtifacts: ["config.json", "tokenizer.json", "onnx/encoder_model.onnx", "onnx/decoder_model_merged.onnx"],
    license: "Apache-2.0",
  },
  {
    repo: "Xenova/opus-mt-fr-en",
    revision: "6b166a182780e118c997879d0ad5be4b53671644",
    role: "translation",
    task: "translation",
    requiredArtifacts: ["config.json", "tokenizer.json", "onnx/encoder_model.onnx", "onnx/decoder_model_merged.onnx"],
    license: "Apache-2.0",
  },
  {
    repo: "Xenova/opus-mt-es-en",
    revision: "eadfd7c658a9d8929ac3b8e996b68a68e2c7d480",
    role: "translation",
    task: "translation",
    requiredArtifacts: ["config.json", "tokenizer.json", "onnx/encoder_model.onnx", "onnx/decoder_model_merged.onnx"],
    license: "Apache-2.0",
  },
  {
    repo: "Xenova/opus-mt-it-en",
    revision: "fd0b89b9c052adc1f2f64152f555aa17353728be",
    role: "translation",
    task: "translation",
    requiredArtifacts: ["config.json", "tokenizer.json", "onnx/encoder_model.onnx", "onnx/decoder_model_merged.onnx"],
    license: "Apache-2.0",
  },
  {
    repo: "Xenova/opus-mt-nl-en",
    revision: "82c42d95d1508037cbe7172d85fd4e940a2f3584",
    role: "translation",
    task: "translation",
    requiredArtifacts: ["config.json", "tokenizer.json", "onnx/encoder_model.onnx", "onnx/decoder_model_merged.onnx"],
    license: "Apache-2.0",
  },
  {
    repo: "Xenova/opus-mt-ru-en",
    revision: "afe8c6c738ec81b6d033fd8f44f9678a639a7c67",
    role: "translation",
    task: "translation",
    requiredArtifacts: ["config.json", "tokenizer.json", "onnx/encoder_model.onnx", "onnx/decoder_model_merged.onnx"],
    license: "CC-BY-4.0",
  },
  {
    repo: "Xenova/opus-mt-zh-en",
    revision: "39d480d52a9ea3065a1f117adfe4dbc55de10e6f",
    role: "translation",
    task: "translation",
    requiredArtifacts: ["config.json", "tokenizer.json", "onnx/encoder_model.onnx", "onnx/decoder_model_merged.onnx"],
    license: "CC-BY-4.0",
  },
  {
    repo: "Xenova/opus-mt-ja-en",
    revision: "1a906cfaaf7c8f4193f67f5885c082aa6dbd9d16",
    role: "translation",
    task: "translation",
    requiredArtifacts: ["config.json", "tokenizer.json", "onnx/encoder_model.onnx", "onnx/decoder_model_merged.onnx"],
    license: "Apache-2.0",
  },
  {
    repo: "Xenova/opus-mt-ar-en",
    revision: "09c7556866400dcc53562ba8d7035119e7d9a2c1",
    role: "translation",
    task: "translation",
    requiredArtifacts: ["config.json", "tokenizer.json", "onnx/encoder_model.onnx", "onnx/decoder_model_merged.onnx"],
    license: "Apache-2.0",
  },
]);

const MANIFEST_BY_REPO = new Map<string, ModelArtifactSpec>(MODEL_MANIFEST.map((entry) => [entry.repo, entry]));

export function resolveModelSpec(repo: string): ModelArtifactSpec | undefined {
  return MANIFEST_BY_REPO.get(repo);
}

export function resolveModelRevision(repo: string): string | undefined {
  return MANIFEST_BY_REPO.get(repo)?.revision;
}

export function computeEmbeddingIdentity(repo: string, revision?: string, dimensions = 384): string {
  const pinned = revision ?? resolveModelRevision(repo) ?? "unpinned";
  return `${repo}@${pinned}:mean:norm:${dimensions}`;
}

export const DEFAULT_EMBEDDING_SPEC = MODEL_MANIFEST[0];
export const DEFAULT_EMBEDDING_IDENTITY = computeEmbeddingIdentity(
  DEFAULT_EMBEDDING_SPEC.repo,
  DEFAULT_EMBEDDING_SPEC.revision,
  DEFAULT_EMBEDDING_SPEC.embedding?.dimensions ?? 384,
);
