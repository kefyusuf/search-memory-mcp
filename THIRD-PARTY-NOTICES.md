# Third-Party Notices & Model Attributions

`search-memory-mcp` is licensed under the ISC License. It downloads optional ONNX machine-learning model weights at runtime (weights are **not** bundled in the npm package) and depends on third-party native and JavaScript libraries. This file records upstream attributions and license terms for those runtime models and key dependencies.

## Runtime ML Models

All runtime models are pinned to immutable commit revisions in `src/cache/model-manifest.ts`.

| Model Repository                               | Role                            | Upstream Author / Source                                    | License       |
| ---------------------------------------------- | ------------------------------- | ----------------------------------------------------------- | ------------- |
| `Xenova/paraphrase-multilingual-MiniLM-L12-v2` | Multilingual embeddings         | Sentence-Transformers (ONNX conversion by Xenova)           | Apache-2.0    |
| `Xenova/nli-deberta-v3-xsmall`                 | Intent classification           | Microsoft / MoritzLaurer (ONNX conversion by Xenova)        | MIT           |
| `Xenova/ms-marco-MiniLM-L-6-v2`                | Cross-encoder reranker          | Sentence-Transformers (ONNX conversion by Xenova)           | Apache-2.0    |
| `onnx-community/language_detection-ONNX`       | Language detection              | papluca / ONNX Community                                    | MIT           |
| `Xenova/opus-mt-tr-en`                         | Turkish -> English translation  | Helsinki-NLP (Tatoeba-Challenge / OPUS-MT; ONNX by Xenova)  | Apache-2.0    |
| `Xenova/opus-mt-de-en`                         | German -> English translation   | Helsinki-NLP (OPUS-MT; ONNX by Xenova)                      | Apache-2.0    |
| `Xenova/opus-mt-fr-en`                         | French -> English translation   | Helsinki-NLP (OPUS-MT; ONNX by Xenova)                      | Apache-2.0    |
| `Xenova/opus-mt-es-en`                         | Spanish -> English translation  | Helsinki-NLP (OPUS-MT; ONNX by Xenova)                      | Apache-2.0    |
| `Xenova/opus-mt-ja-en`                         | Japanese -> English translation | Helsinki-NLP (OPUS-MT; ONNX by Xenova)                      | Apache-2.0    |
| `Xenova/opus-mt-ar-en`                         | Arabic -> English translation   | Helsinki-NLP (OPUS-MT; ONNX by Xenova)                      | Apache-2.0    |
| `Xenova/opus-mt-ru-en`                         | Russian -> English translation  | Helsinki-NLP (`Helsinki-NLP/opus-mt-ru-en`; ONNX by Xenova) | **CC-BY-4.0** |
| `Xenova/opus-mt-zh-en`                         | Chinese -> English translation  | Helsinki-NLP (`Helsinki-NLP/opus-mt-zh-en`; ONNX by Xenova) | **CC-BY-4.0** |

### CC-BY-4.0 Attribution Notice

When cross-lingual translation (`ENABLE_CROSSLINGUAL=true`) is used for Russian or Chinese queries, the runtime downloads `Xenova/opus-mt-ru-en` and/or `Xenova/opus-mt-zh-en`, derived from the [Helsinki-NLP OPUS-MT](https://huggingface.co/Helsinki-NLP) models licensed under the [Creative Commons Attribution 4.0 International License (CC-BY-4.0)](https://creativecommons.org/licenses/by/4.0/). No modifications are made to the model weights by this project.

## Notable Runtime Dependencies

- **`sqlite-vec`** (Alex Garcia, https://github.com/asg017/sqlite-vec): Dual-licensed under **MIT OR Apache-2.0** (the upstream npm package metadata currently lists `"MIT OR Apache"` without an embedded LICENSE file; the upstream repository LICENSE-MIT and LICENSE-APACHE apply).
- **`@huggingface/transformers`**: Apache-2.0.
- **`better-sqlite3`**: MIT.
- **`playwright`**: Apache-2.0.
- **`@modelcontextprotocol/sdk`**: MIT.
