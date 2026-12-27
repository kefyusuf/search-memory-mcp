import { promises as dns } from "node:dns";
import { measureProviderPhase } from "./runtime/provider-timing.js";
import { isIP } from "node:net";
import { isPublicConnectionAddress } from "./security/guarded-lookup.js";

export type UrlSafetyResult =
  | { ok: true; url: URL }
  | { ok: false; reason: "invalid_url" | "unsupported_protocol" | "private_host"; hostname?: string };

export function isPrivateIP(ip: string): boolean {
  return !isPublicConnectionAddress(ip);
}

export async function isPrivateHost(hostname: string): Promise<boolean> {
  // URL.hostname includes brackets around IPv6 literals; net.isIP does not
  // accept those brackets, and DNS must never be queried for an IP literal.
  const lower = hostname.toLowerCase();
  const host = lower.startsWith("[") && lower.endsWith("]") ? lower.slice(1, -1) : lower;
  const normalized = lower.replace(/\.+$/, "");

  if (
    normalized === "localhost" ||
    normalized === "localhost6" ||
    normalized.endsWith(".localhost") ||
    normalized.endsWith(".localhost6") ||
    normalized === "0.0.0.0"
  ) {
    return true;
  }

  if (isIP(host)) {
    return isPrivateIP(host);
  }

  const [addresses, addresses6] = await Promise.all([
    measureProviderPhase("dns4Ms", () => dns.resolve4(host).catch(() => [])),
    measureProviderPhase("dns6Ms", () => dns.resolve6(host).catch(() => [])),
  ]);
  const allAddresses = [...addresses, ...addresses6];

  // Fail closed if DNS supplies no addresses. A failed lookup must not
  // authorize a later connection that can resolve to a private target.
  if (allAddresses.length === 0) return true;

  for (const ip of allAddresses) {
    if (isPrivateIP(ip)) return true;
  }

  return false;
}

export function isSupportedFetchProtocol(protocol: string): boolean {
  return protocol === "http:" || protocol === "https:";
}

export async function validatePublicHttpUrl(rawUrl: string): Promise<UrlSafetyResult> {
  let parsed: URL;

  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, reason: "invalid_url" };
  }

  if (!isSupportedFetchProtocol(parsed.protocol)) {
    return { ok: false, reason: "unsupported_protocol", hostname: parsed.hostname };
  }

  if (await isPrivateHost(parsed.hostname)) {
    return { ok: false, reason: "private_host", hostname: parsed.hostname };
  }

  return { ok: true, url: parsed };
}
