import { FETCH_TIMEOUT_MS, MAX_FETCH_ATTEMPTS, MAX_RESPONSE_BYTES } from "./limits.js";
import { assertPublicHttps, type DnsLookup } from "./public-url.js";

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export type PageFetchResult =
  | { ok: true; finalUrl: string; contentType: string; body: string }
  | { ok: false; reason: string; blocked?: boolean };

export type PageFetchOptions = {
  signal?: AbortSignal;
  timeoutMs?: number;
  maxBytes?: number;
  fetchImpl?: FetchLike;
  lookup?: DnsLookup;
};

/**
 * Redirects are checked one hop at a time. Automatic following would accept a
 * public https URL that redirects to a private address.
 */
export async function fetchPublicPage(rawUrl: string, options: PageFetchOptions = {}): Promise<PageFetchResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? FETCH_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? MAX_RESPONSE_BYTES;
  let current = rawUrl;

  for (let attempt = 0; attempt < MAX_FETCH_ATTEMPTS; attempt += 1) {
    let url: URL;
    try {
      url = await assertPublicHttps(current, options.lookup);
    } catch (error) {
      const message = error instanceof Error ? error.message : "That address is not a public website.";
      return { ok: false, reason: message, blocked: true };
    }

    const timeout = AbortSignal.timeout(timeoutMs);
    const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
    let response: Response;
    try {
      response = await fetchImpl(url.toString(), {
        method: "GET",
        redirect: "manual",
        signal,
        headers: { accept: "text/html, text/markdown, text/plain;q=0.9" },
      });
    } catch (error) {
      if (options.signal?.aborted) return { ok: false, reason: "The read was stopped before the page was retrieved." };
      const timedOut = error instanceof Error && error.name === "TimeoutError";
      return {
        ok: false,
        reason: timedOut ? "The page took too long to respond. Paste the text or choose a local Markdown file instead." : "The page could not be retrieved. Paste the text or choose a local Markdown file instead.",
      };
    }

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location) return { ok: false, reason: "The page redirected without a destination. It was not read." };
      current = new URL(location, url).toString();
      continue;
    }

    if (response.status < 200 || response.status >= 300) {
      return {
        ok: false,
        blocked: true,
        reason: `The page responded with ${response.status} and was not read. Paste the text or choose a local Markdown file instead.`,
      };
    }

    const contentType = (response.headers.get("content-type") ?? "").toLowerCase();
    if (!/text\/html|text\/markdown|text\/plain|application\/xhtml\+xml/.test(contentType) && contentType !== "") {
      return {
        ok: false,
        reason: "The page is not an article or Markdown document. It was not read. Paste the text or choose a local Markdown file instead.",
      };
    }

    const reader = response.body?.getReader();
    if (!reader) return { ok: false, reason: "The page had no readable text." };
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (true) {
      if (options.signal?.aborted) {
        await reader.cancel();
        return { ok: false, reason: "The read was stopped before the page was retrieved." };
      }
      const next = await reader.read();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        return {
          ok: false,
          reason: "The page is larger than the read limit and was not read. Paste an excerpt or choose a local Markdown file instead.",
        };
      }
      chunks.push(next.value);
    }
    const body = new TextDecoder("utf-8", { fatal: false }).decode(Buffer.concat(chunks));
    if (!body.trim()) return { ok: false, reason: "The page had no readable text. Paste the text or choose a local Markdown file instead." };
    return { ok: true, finalUrl: url.toString(), contentType, body };
  }

  return { ok: false, reason: "The page redirected too many times and was not read." };
}
