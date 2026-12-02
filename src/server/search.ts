import type { SearchHit } from "../shared/types.js";
import type { FetchLike } from "./fetch-page.js";
import { assertPublicHttps, type DnsLookup } from "./public-url.js";

export type SearchAdapter = {
  search(query: string, signal?: AbortSignal): Promise<SearchHit[]>;
};

type TavilyResult = {
  title?: string;
  url?: string;
  content?: string;
};

export function createTavilySearch(apiKey: string, fetchImpl: FetchLike = fetch, lookup?: DnsLookup): SearchAdapter {
  return {
    async search(query, signal) {
      const response = await fetchImpl("https://api.tavily.com/search", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          api_key: apiKey,
          query,
          max_results: 5,
          search_depth: "basic",
          include_answer: false,
        }),
        signal,
      });
      if (!response.ok) {
        throw new Error("Search did not respond. Try again, or add a page link instead.");
      }
      const payload = (await response.json()) as { results?: TavilyResult[] };
      const hits: SearchHit[] = [];
      for (const result of payload.results ?? []) {
        if (!result.url || !result.title) continue;
        try {
          const url = await assertPublicHttps(result.url, lookup);
          hits.push({
            title: result.title,
            url: url.toString(),
            snippet: (result.content ?? "").slice(0, 400),
          });
        } catch {
          continue;
        }
      }
      return hits;
    },
  };
}
