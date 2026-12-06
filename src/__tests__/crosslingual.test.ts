import { describe, it, expect, vi } from "vitest";

const { pipelineMock } = vi.hoisted(() => ({ pipelineMock: vi.fn() }));
vi.mock("@huggingface/transformers", () => ({ pipeline: pipelineMock }));

import { CrossLingualEngine, OPUS_MT_REGISTRY } from "../cache/crosslingual.js";

describe("CrossLingualEngine", () => {
  it("should detect English queries as non-cross-search", () => {
    const engine = new CrossLingualEngine();
    expect(engine.shouldCrossSearch("technical", "eng_Latn")).toBe(false);
  });

  it("should trigger cross-search for technical non-English queries", () => {
    const engine = new CrossLingualEngine();
    expect(engine.shouldCrossSearch("technical", "tur_Latn")).toBe(true);
    expect(engine.shouldCrossSearch("technical", "fra_Latn")).toBe(true);
    expect(engine.shouldCrossSearch("technical", "deu_Latn")).toBe(true);
  });

  it("should trigger cross-search for general non-English queries", () => {
    const engine = new CrossLingualEngine();
    expect(engine.shouldCrossSearch("general", "tur_Latn")).toBe(true);
  });

  it("should not trigger cross-search for news intent", () => {
    const engine = new CrossLingualEngine();
    expect(engine.shouldCrossSearch("news", "tur_Latn")).toBe(false);
  });

  it("passes Portuguese through unchanged without attempting a model download", async () => {
    const engine = new CrossLingualEngine();
    await expect(engine.translateToEnglish("como configurar o pgbouncer", "por_Latn")).resolves.toBe(
      "como configurar o pgbouncer",
    );
    expect(pipelineMock).not.toHaveBeenCalled();
  });

  it("does not register the withdrawn Portuguese model", () => {
    expect(OPUS_MT_REGISTRY.por_Latn).toBeUndefined();
  });
});
