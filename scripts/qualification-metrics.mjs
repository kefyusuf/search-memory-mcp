import assert from "node:assert/strict";

export function validateFixture(data) {
  assert.equal(data.version, "standalone-v1");
  assert(data.documents.length > 0 && data.queries.length > 0);
  const docs = new Map(data.documents.map((doc) => [doc.source, doc]));
  assert.equal(docs.size, data.documents.length);
  assert.equal(new Set(data.queries.map((row) => row.id)).size, data.queries.length);
  assert.equal(new Set(data.queries.map((row) => row.query.trim().toLowerCase())).size, data.queries.length);
  for (const row of data.queries) {
    assert(["tuning", "held-out"].includes(row.split));
    assert(["en", "tr"].includes(row.language));
    assert(["positive", "paraphrase", "cross-language", "answerless"].includes(row.group));
    assert.equal(row.group === "answerless", row.relevantSources.length === 0);
    assert.equal(new Set(row.relevantSources).size, row.relevantSources.length);
    for (const source of row.relevantSources) {
      assert(docs.has(source));
      assert(row.evidence.some((item) => item.source === source));
    }
    for (const evidence of row.evidence) {
      assert(row.relevantSources.includes(evidence.source));
      assert(evidence.quote.length > 0 && docs.get(evidence.source)?.content.includes(evidence.quote));
    }
  }
  for (const split of ["tuning", "held-out"]) {
    const rows = data.queries.filter((row) => row.split === split);
    for (const language of ["en", "tr"]) assert(rows.some((row) => row.language === language));
    for (const group of ["positive", "paraphrase", "cross-language", "answerless"])
      assert(rows.some((row) => row.group === group));
  }
}

export function scoreQuery(row, hits, documents) {
  const sources = [...new Set(hits.map((hit) => hit.source))];
  const relevant = new Set(row.relevantSources);
  const first = sources.findIndex((source) => relevant.has(source));
  const docs = new Map(documents.map((doc) => [doc.source, doc]));
  return {
    ...row,
    retrievedSources: sources,
    duplicateSourceChunks: hits.length - sources.length,
    precisionAt1: relevant.has(sources[0]) ? 1 : 0,
    recallAt5:
      relevant.size === 0 ? 0 : sources.slice(0, 5).filter((source) => relevant.has(source)).length / relevant.size,
    reciprocalRank: first < 0 ? 0 : 1 / (first + 1),
    // This checks source/excerpt provenance, not generated-answer entailment.
    attributionErrors: hits.flatMap((hit, index) =>
      typeof hit.text !== "string" || !hit.text.length || !docs.get(hit.source)?.content.includes(hit.text)
        ? [{ index, source: hit.source }]
        : [],
    ),
    missingSources: row.relevantSources.filter((source) => !sources.includes(source)),
  };
}

export function summarize(rows) {
  const positive = rows.filter((row) => row.relevantSources.length > 0);
  const negative = rows.filter((row) => row.relevantSources.length === 0);
  const mean = (key) => (positive.length ? positive.reduce((sum, row) => sum + row[key], 0) / positive.length : null);
  return {
    positive: {
      count: positive.length,
      precisionAt1: mean("precisionAt1"),
      recallAt5: mean("recallAt5"),
      mrr: mean("reciprocalRank"),
    },
    answerless: {
      count: negative.length,
      emptyResults: negative.filter((row) => row.retrievedSources.length === 0).length,
    },
    attributionErrors: rows.reduce((sum, row) => sum + row.attributionErrors.length, 0),
  };
}
