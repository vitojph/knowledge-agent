import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

export class PublicUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PublicUrlError";
  }
}

export type DnsLookup = (hostname: string) => Promise<string[]>;

const BLOCKED_SUFFIXES = [".local", ".localhost", ".internal", ".localdomain"];
const BLOCKED_HOSTS = new Set(["localhost", "metadata.google.internal", "metadata.google.internal."]);

export function isPrivateAddress(address: string): boolean {
  const ip = address.toLowerCase().replace(/^\[|\]$/g, "");
  const mapped = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  const value = mapped?.[1] ?? ip;
  if (value.includes(":")) {
    if (value === "::" || value === "::1") return true;
    if (value.startsWith("fe80:") || value.startsWith("fc") || value.startsWith("fd")) return true;
    return false;
  }
  const parts = value.split(".").map((part) => Number(part));
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return true;
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b !== undefined && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b !== undefined && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a !== undefined && a >= 224) return true;
  return false;
}

export async function defaultLookup(hostname: string): Promise<string[]> {
  const records = await lookup(hostname, { all: true, verbatim: true });
  return records.map((record) => record.address);
}

export async function assertPublicHttps(raw: string, resolve: DnsLookup = defaultLookup): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new PublicUrlError("Enter a full https link.");
  }
  if (url.protocol !== "https:") throw new PublicUrlError("Only public https links can be read.");
  if (url.username || url.password) throw new PublicUrlError("Links with a username or password are not allowed.");
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!host || BLOCKED_HOSTS.has(host) || BLOCKED_SUFFIXES.some((suffix) => host.endsWith(suffix))) {
    throw new PublicUrlError("That address is not a public website.");
  }
  if (isIP(host)) {
    if (isPrivateAddress(host)) throw new PublicUrlError("That address is not a public website.");
    return url;
  }
  let addresses: string[];
  try {
    addresses = await resolve(host);
  } catch {
    throw new PublicUrlError("That address could not be resolved.");
  }
  if (addresses.length === 0 || addresses.some((address) => isPrivateAddress(address))) {
    throw new PublicUrlError("That address is not a public website.");
  }
  return url;
}
