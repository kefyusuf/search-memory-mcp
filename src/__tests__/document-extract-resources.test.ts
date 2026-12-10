import { strToU8 } from "fflate";
import { afterEach, describe, expect, it, vi } from "vitest";
import { docx, epub, pdf } from "./document-fixtures.js";

const mocks = vi.hoisted(() => ({
  windowCloses: 0,
  pdfCleanups: 0,
  pdfDestroys: 0,
}));

vi.mock("jsdom", async (importOriginal) => {
  const actual = await importOriginal<typeof import("jsdom")>();
  class TrackedJSDOM extends actual.JSDOM {
    constructor(...args: ConstructorParameters<typeof actual.JSDOM>) {
      super(...args);
      const originalClose = this.window.close.bind(this.window);
      this.window.close = () => {
        mocks.windowCloses += 1;
        return originalClose();
      };
    }
  }
  return { ...actual, JSDOM: TrackedJSDOM };
});

vi.mock("unpdf", async (importOriginal) => {
  const actual = await importOriginal<typeof import("unpdf")>();
  return {
    ...actual,
    getDocumentProxy: async (...args: Parameters<typeof actual.getDocumentProxy>) => {
      const proxy = await actual.getDocumentProxy(...args);
      const origCleanup = proxy.cleanup.bind(proxy);
      proxy.cleanup = async (...cArgs) => {
        mocks.pdfCleanups += 1;
        return origCleanup(...cArgs);
      };
      const maybeTask = (proxy as unknown as { loadingTask?: { destroy?: () => Promise<void> } }).loadingTask;
      if (maybeTask && typeof maybeTask.destroy === "function") {
        const origDestroy = maybeTask.destroy.bind(maybeTask);
        maybeTask.destroy = async () => {
          mocks.pdfDestroys += 1;
          return origDestroy();
        };
      }
      return proxy;
    },
  };
});

import { extractDocument } from "../documents/extract.js";

describe("issue #170: document extraction resource cleanup", () => {
  afterEach(() => {
    mocks.windowCloses = 0;
    mocks.pdfCleanups = 0;
    mocks.pdfDestroys = 0;
  });

  it("closes every JSDOM window created during HTML, DOCX, and EPUB extraction", async () => {
    await extractDocument({ data: strToU8("<html><body><p>Hello</p></body></html>"), contentType: "text/html" });
    expect(mocks.windowCloses).toBe(1);

    mocks.windowCloses = 0;
    await extractDocument({ data: docx(["Paragraph one"], "Title") });
    // word/document.xml + docProps/core.xml
    expect(mocks.windowCloses).toBe(2);

    mocks.windowCloses = 0;
    await extractDocument({
      data: epub([{ id: "ch1", html: "<p>Body</p>" }], "Book"),
      filename: "book.epub",
    });
    // container.xml + content.opf + ch1.xhtml
    expect(mocks.windowCloses).toBe(3);

    // Stops parsing remaining EPUB spine chapters once maxChars is reached.
    mocks.windowCloses = 0;
    const chapters = Array.from({ length: 10 }, (_, idx) => ({
      id: `ch${idx + 1}`,
      html: `<p>${"z".repeat(120)}</p>`,
    }));
    const bounded = await extractDocument(
      { data: epub(chapters, "Large Book"), filename: "large.epub" },
      { maxChars: 100 },
    );
    expect(bounded.text).toHaveLength(100);
    // container.xml + content.opf + 1 chapter (stops before parsing chapters 2..10)
    expect(mocks.windowCloses).toBe(3);
  });

  it("cleans up and destroys the PDF document proxy after extraction", async () => {
    const res = await extractDocument({ data: pdf("Clean PDF cleanup test"), filename: "test.pdf" });
    expect(res.text).toContain("Clean PDF cleanup test");
    expect(mocks.pdfCleanups).toBeGreaterThanOrEqual(1);
    expect(mocks.pdfDestroys).toBeGreaterThanOrEqual(1);
  });
});
