import { describe, expect, it } from "vitest";
import { strToU8, zipSync } from "fflate";
import { DocumentExtractionError, extractDocument } from "../documents/extract.js";
import { docx, epub, pdf } from "./document-fixtures.js";

describe("extractDocument", () => {
  it("extracts PDF text and title", async () => {
    const result = await extractDocument({ data: pdf("Kubernetes uses PgBouncer"), filename: "pool.pdf" });
    expect(result).toMatchObject({ format: "pdf", title: "Sample PDF" });
    expect(result.text).toContain("Kubernetes uses PgBouncer");
  });

  it("extracts DOCX paragraphs in order with the core title", async () => {
    const result = await extractDocument({ data: docx(["First paragraph.", "Second & last."], "Pooling notes") });
    expect(result).toEqual({ format: "docx", title: "Pooling notes", text: "First paragraph.\n\nSecond & last." });
  });

  it("extracts EPUB chapters in spine order without markup", async () => {
    const result = await extractDocument({
      data: epub(
        [
          { id: "ch1", html: "<h1>One</h1><p>Chapter one text.</p>" },
          { id: "ch2", html: "<h1>Two</h1><p>Chapter two text.</p>" },
        ],
        "Sample Book",
      ),
      filename: "book.epub",
    });
    expect(result.format).toBe("epub");
    expect(result.title).toBe("Sample Book");
    expect(result.text.indexOf("Chapter two text.")).toBeLessThan(result.text.indexOf("Chapter one text."));
    expect(result.text).not.toMatch(/<|p\{\}/);
  });

  it("converts HTML to Markdown and passes plain text through", async () => {
    const html = await extractDocument({
      data: strToU8("<html><head><title>Doc</title></head><body><h1>Hello</h1><p>World</p></body></html>"),
      contentType: "text/html; charset=utf-8",
    });
    expect(html).toMatchObject({ format: "html", title: "Doc" });
    expect(html.text).toContain("# Hello");
    expect(html.text).toContain("World");

    const text = await extractDocument({ data: strToU8("# Notes\n\nPlain markdown."), filename: "notes.md" });
    expect(text).toEqual({ format: "text", text: "# Notes\n\nPlain markdown." });
  });

  it("rejects unsupported and oversized input", async () => {
    await expect(extractDocument({ data: new Uint8Array([0, 1, 2, 3]), filename: "image.png" })).rejects.toMatchObject({
      code: "unsupported_format",
    });
    await expect(extractDocument({ data: zipSync({ "random.txt": strToU8("x") }) })).rejects.toMatchObject({
      code: "unsupported_format",
    });
    await expect(
      extractDocument({ data: strToU8("x".repeat(101)), filename: "a.txt" }, { maxBytes: 100 }),
    ).rejects.toMatchObject({ code: "too_large" });
  });

  it("refuses archives that expand beyond the limit", async () => {
    const bomb = docx(["a".repeat(200_000)]);
    await expect(extractDocument({ data: bomb }, { maxExpandedBytes: 100_000 })).rejects.toBeInstanceOf(
      DocumentExtractionError,
    );
  });

  it("caps extracted text length", async () => {
    const result = await extractDocument({ data: strToU8("y".repeat(500)), filename: "a.txt" }, { maxChars: 100 });
    expect(result.text).toHaveLength(100);
  });

  it("rejects a ZIP archive whose forged originalSize header hides expansion past maxExpandedBytes", async () => {
    const valid = docx(["a".repeat(200_000)]);
    const forged = new Uint8Array(valid);
    const view = new DataView(forged.buffer, forged.byteOffset, forged.byteLength);
    // Zero out uncompressed-size fields in every Local File Header (PK\x03\x04, +22)
    // and Central Directory Header (PK\x01\x02, +24) so header accounting sees 0 bytes.
    for (let i = 0; i <= forged.byteLength - 30; i++) {
      if (forged[i] === 0x50 && forged[i + 1] === 0x4b) {
        if (forged[i + 2] === 0x03 && forged[i + 3] === 0x04) {
          view.setUint32(i + 22, 1, true);
        } else if (forged[i + 2] === 0x01 && forged[i + 3] === 0x02) {
          view.setUint32(i + 24, 1, true);
        }
      }
    }
    await expect(extractDocument({ data: forged }, { maxExpandedBytes: 10_000 })).rejects.toMatchObject({
      code: "too_large",
    });
  });

  it("deduplicates repeated EPUB spine itemref entries to prevent amplification", async () => {
    const repeatedSpine = Array.from({ length: 25 }, () => '<itemref idref="ch1"/>').join("");
    const dupEpub = zipSync({
      mimetype: strToU8("application/epub+zip"),
      "META-INF/container.xml": strToU8(
        '<?xml version="1.0"?><container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>',
      ),
      "OEBPS/content.opf": strToU8(
        `<?xml version="1.0"?><package xmlns:dc="http://purl.org/dc/elements/1.1/"><metadata><dc:title>Dup Book</dc:title></metadata><manifest><item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/></manifest><spine>${repeatedSpine}</spine></package>`,
      ),
      "OEBPS/ch1.xhtml": strToU8("<html><body><p>Unique chapter sentence.</p></body></html>"),
    });

    const result = await extractDocument({ data: dupEpub, filename: "dup.epub" });
    const occurrences = result.text.match(/Unique chapter sentence\./g) ?? [];
    expect(occurrences).toHaveLength(1);
  });

  it("caps EPUB spine chapters via maxEpubChapters", async () => {
    const chapters = Array.from({ length: 10 }, (_, idx) => ({
      id: `ch${idx + 1}`,
      html: `<p>Chapter marker ${idx + 1}</p>`,
    }));
    const book = epub(chapters, "Many Chapters");
    const result = await extractDocument({ data: book, filename: "many.epub" }, { maxEpubChapters: 3 });
    const markers = result.text.match(/Chapter marker \d+/g) ?? [];
    expect(markers).toHaveLength(3);
  });
});
