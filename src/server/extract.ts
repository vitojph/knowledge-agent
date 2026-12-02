import { Readability } from "@mozilla/readability";
import { JSDOM } from "jsdom";
import TurndownService from "turndown";
import { EXCERPT_CHARS } from "./limits.js";

export type ExtractedArticle = {
  title: string;
  markdown: string;
};

const turndown = new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced" });

/**
 * Readability needs a DOM. Scripts stay off: jsdom does not run them unless
 * `runScripts` is set, and this call never sets it.
 */
export function extractArticle(html: string, pageUrl: string): ExtractedArticle | { reason: string } {
  const dom = new JSDOM(html, { url: pageUrl, contentType: "text/html" });
  try {
    const article = new Readability(dom.window.document).parse();
    if (!article?.content || !article.textContent?.trim()) {
      return { reason: "No article text could be extracted. Paste the text or choose a local Markdown file instead." };
    }
    const markdown = turndown.turndown(article.content).replace(/\n{3,}/g, "\n\n").trim();
    if (!markdown) {
      return { reason: "No article text could be extracted. Paste the text or choose a local Markdown file instead." };
    }
    return { title: article.title?.trim() || pageUrl, markdown };
  } finally {
    dom.window.close();
  }
}

export function excerptWindow(text: string, focus?: string): { text: string; startLine: number; endLine: number; heading: string } {
  const normalized = text.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  let start = 0;
  if (focus?.trim()) {
    const needle = focus.trim().toLowerCase();
    const found = lines.findIndex((line) => line.toLowerCase().includes(needle));
    if (found >= 0) start = found;
  }
  const chosen: string[] = [];
  let used = 0;
  let end = start;
  for (let index = start; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (used + line.length > EXCERPT_CHARS && chosen.length > 0) break;
    chosen.push(line);
    used += line.length + 1;
    end = index;
    if (used >= EXCERPT_CHARS) break;
  }
  let heading = "Start";
  for (let index = start; index >= 0; index -= 1) {
    const match = /^(#{1,6})\s+(.+)$/.exec(lines[index] ?? "");
    if (match?.[2]) {
      heading = match[2].trim();
      break;
    }
  }
  return {
    text: chosen.join("\n").trim().slice(0, EXCERPT_CHARS),
    startLine: start + 1,
    endLine: end + 1,
    heading,
  };
}
