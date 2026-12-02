import { afterEach, describe, expect, it, vi } from "vitest";
import { parseEnvBool, parseMaxNotes } from "../runtime/env.js";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("parseMaxNotes", () => {
  it("returns the default when unset or empty", () => {
    expect(parseMaxNotes(undefined)).toBe(500);
    expect(parseMaxNotes("")).toBe(500);
    expect(parseMaxNotes("   ")).toBe(500);
  });

  it("parses a valid positive integer", () => {
    expect(parseMaxNotes("600")).toBe(600);
    expect(parseMaxNotes(" 42 ")).toBe(42);
    expect(parseMaxNotes("1")).toBe(1);
  });

  it.each(["-5", "0", "2.9", "1e3", "abc", "9007199254740992"])(
    "clamps invalid value %s to the default with a loud warning",
    (raw) => {
      const warn = vi.spyOn(console, "error").mockImplementation(() => {});
      expect(parseMaxNotes(raw)).toBe(500);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0][0]).toContain("MEMORY_MAX_NOTES");
    },
  );

  it("honors a custom fallback", () => {
    const warn = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(parseMaxNotes("-1", 250)).toBe(250);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe("parseEnvBool", () => {
  it("returns the default when unset", () => {
    expect(parseEnvBool(undefined, false)).toBe(false);
    expect(parseEnvBool(undefined, true)).toBe(true);
  });

  it("accepts true/1 case-insensitively with surrounding whitespace", () => {
    expect(parseEnvBool("true", false)).toBe(true);
    expect(parseEnvBool("TRUE", false)).toBe(true);
    expect(parseEnvBool("True", false)).toBe(true);
    expect(parseEnvBool("1", false)).toBe(true);
    expect(parseEnvBool(" 1 ", false)).toBe(true);
  });

  it("treats other defined values as false", () => {
    expect(parseEnvBool("FALSE", true)).toBe(false);
    expect(parseEnvBool("0", true)).toBe(false);
    expect(parseEnvBool("no", true)).toBe(false);
    expect(parseEnvBool("", true)).toBe(false);
  });
});
