import { describe, expect, it } from "vitest";
import { stripTags } from "../providers/shared.js";
import { parseMarginaliaResults, parseYahooResults } from "../search-utils.js";

describe("CodeQL security & sanitization regressions", () => {
  it("strips nested HTML tags and angle brackets completely in stripTags", () => {
    expect(stripTags("<scr<script>ipt>alert(1)</script>")).toBe("alert(1)");
    expect(stripTags("<b>Hello</b> <i>World</i>")).toBe("Hello World");
    expect(stripTags("a < b")).toBe("a  b");
  });

  it("matches exact host or subdomain rather than arbitrary suffix in parseYahooResults and parseMarginaliaResults", () => {
    const yahooHtml = [
      `<div class="algo"><div class="compTitle"><a href="https://notyahoo.com/article"><h3>Not Yahoo</h3></a></div><div class="compText"><p>Valid external site</p></div></div>`,
      `<div class="algo"><div class="compTitle"><a href="https://news.yahoo.com/internal"><h3>Yahoo Subdomain</h3></a></div><div class="compText"><p>Should be filtered</p></div></div>`,
      `<div class="algo"><div class="compTitle"><a href="https://yahoo.com/root"><h3>Yahoo Root</h3></a></div><div class="compText"><p>Should be filtered</p></div></div>`,
    ].join("");
    const yahooResults = parseYahooResults(yahooHtml);
    expect(yahooResults.map((r) => r.url)).toEqual(["https://notyahoo.com/article"]);

    const marginaliaHtml = [
      `<main><div class="border"><h2><a href="https://notmarginalia-search.com/doc">External</a></h2><p class="mt-2">Valid</p></div>`,
      `<div class="border"><h2><a href="https://sub.marginalia-search.com/doc">Sub</a></h2><p class="mt-2">Filtered</p></div>`,
      `<div class="border"><h2><a href="https://marginalia-search.com/doc">Root</a></h2><p class="mt-2">Filtered</p></div></main>`,
    ].join("");
    const marginaliaResults = parseMarginaliaResults(marginaliaHtml);
    expect(marginaliaResults.map((r) => r.url)).toEqual(["https://notmarginalia-search.com/doc"]);
  });
});
