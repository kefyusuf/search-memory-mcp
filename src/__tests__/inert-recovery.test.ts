import { expect, it } from "vitest";
import { parseBingResults, parseMarginaliaResults } from "../search-utils.js";
import { assertSearchDocumentOutcome } from "../providers/html-outcome.js";
it.each([parseBingResults, parseMarginaliaResults])(
  "parses fresh inert documents without browsing contexts",
  (parse) => {
    const docs: Document[] = [];
    for (const page of ['<main id="first"><script>throw 1</script></main>', "<main>second</main>"])
      parse(page, (doc) => docs.push(doc));
    expect(docs[0] === docs[1]).toBe(false);
    expect(docs[1]?.querySelector("#first")).toBeNull();
    expect(docs.map((d) => d.defaultView === null)).toEqual([true, true]);
  },
);
it("keeps Bing challenge detection ahead of embedded hits", () => {
  expect(() =>
    parseBingResults(
      '<form action="/turing/captcha"></form><div class="b_algo"><h2><a href="https://example.org/">hit</a></h2></div>',
      (doc, n) => assertSearchDocumentOutcome("bing", doc, n),
    ),
  ).toThrow(/challenge/);
});
