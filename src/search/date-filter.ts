import type { SearchResultItem } from "../cache/types.js";

export type DateRange = {
  /** Inclusive lower bound, YYYY-MM-DD */
  from?: string;
  /** Inclusive upper bound, YYYY-MM-DD */
  to?: string;
};

export type DateFilterOptions = {
  /** Keep results with no detected date (default true). */
  keepUndated?: boolean;
};

const ISO_DATE = /\b(\d{4})-(\d{2})-(\d{2})\b/g;
const STRICT_ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

const MONTH_NAMES: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function formatDate(year: number, month: number, day: number): string | null {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null;
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    return null;
  }
  return `${String(year).padStart(4, "0")}-${pad(month)}-${pad(day)}`;
}

function parseStrictIsoDate(value: string): string | null {
  const match = value.match(STRICT_ISO_DATE);
  if (!match) return null;
  return formatDate(Number(match[1]), Number(match[2]), Number(match[3]));
}

function parseIsoDateInText(text: string): string | null {
  for (const match of text.matchAll(ISO_DATE)) {
    const formatted = formatDate(Number(match[1]), Number(match[2]), Number(match[3]));
    if (formatted) return formatted;
  }
  return null;
}

function parseMonthNameDate(text: string): string | null {
  // "Mar 15, 2024" | "March 15 2024"
  for (const match of text.matchAll(/\b([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})\b/g)) {
    const month = MONTH_NAMES[match[1].toLowerCase()];
    if (!month) continue;
    const formatted = formatDate(Number(match[3]), month, Number(match[2]));
    if (formatted) return formatted;
  }

  // "15 March 2024" | "15 Mar 2024"
  for (const match of text.matchAll(/\b(\d{1,2})\s+([A-Za-z]{3,9})\.?,?\s+(\d{4})\b/g)) {
    const month = MONTH_NAMES[match[2].toLowerCase()];
    if (!month) continue;
    const formatted = formatDate(Number(match[3]), month, Number(match[1]));
    if (formatted) return formatted;
  }

  return null;
}

function parseRelativeDate(text: string): string | null {
  const match = text.match(/\b(\d+)\s+(day|days|week|weeks|month|months|year|years)\s+ago\b/i);
  if (!match) return null;

  const amount = Number(match[1]);
  const unit = match[2].toLowerCase();
  const date = new Date();

  if (unit.startsWith("day")) date.setDate(date.getDate() - amount);
  else if (unit.startsWith("week")) date.setDate(date.getDate() - amount * 7);
  else if (unit.startsWith("month")) date.setMonth(date.getMonth() - amount);
  else date.setFullYear(date.getFullYear() - amount);

  return date.toISOString().slice(0, 10);
}

/** Best-effort publish-date extraction from free text (snippet + title). */
export function extractPublishDate(text: string): string | null {
  if (!text) return null;

  const iso = parseIsoDateInText(text);
  if (iso) return iso;

  const monthName = parseMonthNameDate(text);
  if (monthName) return monthName;

  return parseRelativeDate(text);
}

export function isWithinDateRange(
  date: string | null,
  range: DateRange | undefined,
  options?: DateFilterOptions,
): boolean {
  if (!range || (!range.from && !range.to)) return true;

  const keepUndated = options?.keepUndated ?? true;
  if (!date) return keepUndated;

  if (range.from && date < range.from) return false;
  if (range.to && date > range.to) return false;
  return true;
}

export function filterResultsByDate(
  results: SearchResultItem[],
  range: DateRange | undefined,
  options?: DateFilterOptions,
): SearchResultItem[] {
  if (!range || (!range.from && !range.to)) return results;

  return results.filter((item) => {
    // A provider-reported date is authoritative; snippet extraction is only a fallback.
    const providerDate = item.publishedAt ? parseStrictIsoDate(item.publishedAt) : null;
    const date = providerDate ?? extractPublishDate(`${item.title} ${item.snippet}`);
    return isWithinDateRange(date, range, options);
  });
}
