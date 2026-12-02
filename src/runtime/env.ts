/**
 * Shared environment-variable parsing helpers.
 *
 * Centralized so every composition root and tool interprets flags and numeric
 * caps identically (case-insensitive booleans, fail-safe integer caps).
 */

/**
 * Parses MEMORY_MAX_NOTES as a positive safe integer.
 *
 * Invalid values (negative, zero, fractional, exponential, non-numeric, or
 * beyond Number.MAX_SAFE_INTEGER) clamp to the fallback with a loud warning:
 * a negative cap would otherwise turn note eviction into a delete-everything
 * loop while `remember` still reports success.
 */
export function parseMaxNotes(raw: string | undefined, fallback = 500): number {
  const trimmed = raw?.trim() ?? "";
  if (trimmed === "") return fallback;
  if (/^\d+$/.test(trimmed)) {
    const value = Number(trimmed);
    if (Number.isSafeInteger(value) && value > 0) return value;
  }
  console.error(
    `Invalid MEMORY_MAX_NOTES value ${JSON.stringify(raw)}; falling back to ${fallback}. ` +
      "Expected a positive integer (e.g. 500).",
  );
  return fallback;
}

/**
 * Case-insensitive boolean flag: "true"/"1" (any case, surrounding whitespace
 * tolerated) enable; any other defined value disables. Unset keeps the default.
 */
export function parseEnvBool(raw: string | undefined, fallback: boolean): boolean {
  if (raw === undefined) return fallback;
  const normalized = raw.trim().toLowerCase();
  return normalized === "true" || normalized === "1";
}
