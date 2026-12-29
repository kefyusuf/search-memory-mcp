import { parseBingResults, parseMarginaliaResults } from "../../build/search-utils.js";
import { assertSearchDocumentOutcome } from "../../build/providers/html-outcome.js";
import assert from "node:assert/strict";
const times = [];
for (let i = 0; i < 55; i++) {
  const start = performance.now();
  for (let j = 0; j < 2; j++)
    assert.equal(
      parseBingResults('<ol id="b_results"><li class="b_no">There are no results.</li></ol>', (doc, n) =>
        assertSearchDocumentOutcome("bing", doc, n),
      ).length,
      0,
    );
  assert.equal(
    parseMarginaliaResults(
      '<main><div class="border"><h2><a href="https://example.org/">Evaluation benchmarks</a></h2><p class="mt-2">Synthetic fixture</p></div></main>',
    ).length,
    1,
  );
  if (i >= 5) times.push(performance.now() - start);
}
times.sort((a, b) => a - b);
console.log(JSON.stringify({ median: times[24], p95: times[47] }));
