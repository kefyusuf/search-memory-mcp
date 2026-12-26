# Third-Party Notices & Model Attributions

`search-memory-mcp` is licensed under the ISC License. It downloads optional ONNX machine-learning model weights at runtime (weights are **not** bundled in the npm package) and depends on third-party native and JavaScript libraries. This file records upstream attributions and license terms for those runtime models and key dependencies.

## Runtime ML Models

All runtime models are pinned to immutable commit revisions in `src/cache/model-manifest.ts`.

| Model Repository                               | Role                            | Upstream Author / Source                                        | License       |
| ---------------------------------------------- | ------------------------------- | --------------------------------------------------------------- | ------------- |
| `Xenova/paraphrase-multilingual-MiniLM-L12-v2` | Multilingual embeddings         | Sentence-Transformers (ONNX conversion by Xenova)               | Apache-2.0    |
| `Xenova/nli-deberta-v3-xsmall`                 | Intent classification           | Sentence-Transformers cross-encoder (ONNX conversion by Xenova) | Apache-2.0    |
| `Xenova/ms-marco-MiniLM-L-6-v2`                | Cross-encoder reranker          | Sentence-Transformers (ONNX conversion by Xenova)               | Apache-2.0    |
| `onnx-community/language_detection-ONNX`       | Language detection              | papluca / ONNX Community                                        | MIT           |
| `Xenova/opus-mt-tr-en`                         | Turkish -> English translation  | Helsinki-NLP (Tatoeba-Challenge / OPUS-MT; ONNX by Xenova)      | Apache-2.0    |
| `Xenova/opus-mt-de-en`                         | German -> English translation   | Helsinki-NLP (OPUS-MT; ONNX by Xenova)                          | Apache-2.0    |
| `Xenova/opus-mt-fr-en`                         | French -> English translation   | Helsinki-NLP (OPUS-MT; ONNX by Xenova)                          | Apache-2.0    |
| `Xenova/opus-mt-es-en`                         | Spanish -> English translation  | Helsinki-NLP (OPUS-MT; ONNX by Xenova)                          | Apache-2.0    |
| `Xenova/opus-mt-ja-en`                         | Japanese -> English translation | Helsinki-NLP (OPUS-MT; ONNX by Xenova)                          | Apache-2.0    |
| `Xenova/opus-mt-ar-en`                         | Arabic -> English translation   | Helsinki-NLP (OPUS-MT; ONNX by Xenova)                          | Apache-2.0    |
| `Xenova/opus-mt-ru-en`                         | Russian -> English translation  | Helsinki-NLP (`Helsinki-NLP/opus-mt-ru-en`; ONNX by Xenova)     | **CC-BY-4.0** |
| `Xenova/opus-mt-zh-en`                         | Chinese -> English translation  | Helsinki-NLP (`Helsinki-NLP/opus-mt-zh-en`; ONNX by Xenova)     | **CC-BY-4.0** |

The pinned intent-model conversion card names `cross-encoder/nli-deberta-v3-xsmall` as its base model. Its [upstream model card at immutable revision a150876](https://huggingface.co/cross-encoder/nli-deberta-v3-xsmall/blob/a150876415327c80daeff35ca6f68f5ed8cf5c24/README.md) declares Apache-2.0. The former MIT entry was corrected during #259 qualification; no model revision or weight was changed. A missing license field in an ONNX conversion card is distinguished from an explicit license declaration in qualification receipts.

The existing Italian and Dutch translation registry entries are now pinned as well: `Xenova/opus-mt-it-en@fd0b89b9c052adc1f2f64152f555aa17353728be` and `Xenova/opus-mt-nl-en@82c42d95d1508037cbe7172d85fd4e940a2f3584`. They are ONNX conversions by Xenova of Helsinki-NLP OPUS-MT models. The upstream cards declare Apache-2.0 at [Italian source revision 42556a0](https://huggingface.co/Helsinki-NLP/opus-mt-it-en/blob/42556a0848fc726f4d27399f20b19ff6f01afe11/README.md) and [Dutch source revision 48af999](https://huggingface.co/Helsinki-NLP/opus-mt-nl-en/blob/48af999f2c59b10c05ca6e008dcedc07677a9b15/README.md). These pins cover already configured languages; no new language is enabled.

### CC-BY-4.0 Attribution Notice

When cross-lingual translation (`ENABLE_CROSSLINGUAL=true`) is used for Russian or Chinese queries, the runtime downloads `Xenova/opus-mt-ru-en` and/or `Xenova/opus-mt-zh-en`, derived from the [Helsinki-NLP OPUS-MT](https://huggingface.co/Helsinki-NLP) models licensed under the [Creative Commons Attribution 4.0 International License (CC-BY-4.0)](https://creativecommons.org/licenses/by/4.0/). No modifications are made to the model weights by this project.

## Notable Runtime Dependencies

- **`sqlite-vec`** (Alex Garcia, https://github.com/asg017/sqlite-vec): Dual-licensed under **MIT OR Apache-2.0** (the upstream npm package metadata currently lists `"MIT OR Apache"` without an embedded LICENSE file; the upstream repository LICENSE-MIT and LICENSE-APACHE apply).
- **`@huggingface/transformers`**: Apache-2.0.
- **`better-sqlite3`**: MIT.
- **`playwright`**: Apache-2.0.
- **`@modelcontextprotocol/sdk`**: MIT.
