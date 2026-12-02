import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Model, AssistantMessage } from "@earendil-works/pi-ai";
import { createAssistantMessageEventStream, type AssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import type { SourceRecord } from "../shared/types.js";
import type { PageFetchResult } from "./fetch-page.js";

export const FIXTURE_MODEL_ID = "local-check/research";
export const SLOW_URL = "https://example.com/slow-read";
export const BLOCKED_URL = "https://example.com/blocked-page";
export const CITATION_URL = "https://ar5iv.labs.arxiv.org/html/2305.14627";
export const READABILITY_URL = "https://raw.githubusercontent.com/mozilla/readability/main/README.md";

export function fixtureModel(): Model<"openai-completions"> {
  return {
    id: FIXTURE_MODEL_ID,
    name: "Local check model",
    api: "openai-completions",
    provider: "local-check",
    baseUrl: "https://example.invalid",
    reasoning: false,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128_000,
    maxTokens: 4_096,
  };
}

type ToolResultLike = { role: string; content?: { type: string; text?: string }[]; isError?: boolean };

function textOf(message: { content?: unknown }): string {
  if (!message.content) return "";
  if (typeof message.content === "string") return message.content;
  if (!Array.isArray(message.content)) return "";
  return message.content.map((part) => (part && typeof part === "object" && "text" in part ? String(part.text ?? "") : "")).join("\n");
}

function lastUserText(messages: { role: string; content?: unknown }[]): string {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role === "user") return textOf(message);
  }
  return "";
}

function inspectedIds(messages: { role: string; content?: unknown; isError?: boolean }[]): string[] {
  const ids: string[] = [];
  for (const message of messages) {
    if (message.isError) continue;
    for (const match of textOf(message).matchAll(/EXCERPT id=(\S+)/g)) {
      if (match[1]) ids.push(match[1]);
    }
  }
  return ids;
}

function sourceIds(text: string, pattern: RegExp): string[] {
  return [...text.matchAll(pattern)].map((match) => match[1] ?? "").filter(Boolean);
}

function usage(): AssistantMessage["usage"] {
  return {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, totalFromProvider: false },
  };
}

function assistant(model: Model<"openai-completions">, content: AssistantMessage["content"], stopReason: AssistantMessage["stopReason"]): AssistantMessage {
  return {
    role: "assistant",
    content,
    api: model.api,
    provider: model.provider,
    model: model.id,
    stopReason,
    usage: usage(),
    timestamp: Date.now(),
  };
}

function finish(stream: AssistantMessageEventStream, message: AssistantMessage, aborted = false): void {
  if (aborted) stream.push({ type: "error", reason: "aborted", error: message });
  else stream.push({ type: "done", reason: message.stopReason === "toolUse" ? "toolUse" : "stop", message });
}

export function createFixtureStream(sources: SourceRecord[]): StreamFn {
  let calls = 0;
  return (model, context, options) => {
    const stream = createAssistantMessageEventStream();
    const chatModel = model as Model<"openai-completions">;
    if (options?.signal?.aborted) {
      finish(stream, assistant(chatModel, [{ type: "text", text: "Stopped." }], "aborted"), true);
      return stream;
    }
    const messages = context.messages as { role: string; content?: unknown; isError?: boolean }[];
    const userText = lastUserText(messages);
    const transcript = messages.map((message) => textOf(message)).join("\n");
    const toolMessages = messages.filter((message) => message.role === "toolResult") as ToolResultLike[];
    const ids = inspectedIds(messages);
    const attempted = new Set(sourceIds(toolMessages.map((message) => textOf(message)).join("\n"), /source=(\S+)/g));
    const already = new Set(sourceIds(transcript, /source=(\S+)/g));
    const askingGap = /not answer|do not answer|don't answer/i.test(userText);
    const askingConflict = /conflict/i.test(userText);
    const stopCheck = /stop check/i.test(userText);
    const pending = sources.filter((source) => !already.has(source.id) && !attempted.has(source.id));
    const readNext = (target: SourceRecord | undefined): boolean => {
      if (!target || toolMessages.length >= 12) return false;
      calls += 1;
      const focus = target.locator === CITATION_URL ? "citation quality" : target.locator === READABILITY_URL ? "parse()" : "";
      finish(
        stream,
        assistant(
          chatModel,
          [{ type: "toolCall", id: `call_${calls}`, name: "read_source", arguments: { sourceId: target.id, ...(focus ? { focus } : {}) } }],
          "toolUse",
        ),
      );
      return true;
    };

    if (stopCheck && readNext(pending.find((source) => source.locator === SLOW_URL))) return stream;
    if (askingConflict && readNext(pending.find((source) => source.kind === "paste"))) return stream;
    if (/blocked/i.test(userText) && readNext(pending.find((source) => source.locator === BLOCKED_URL))) return stream;
    if (!askingGap && !askingConflict && !stopCheck && !/blocked/i.test(userText) && readNext(pending.find((source) => source.locator !== SLOW_URL))) return stream;

    const citationId = ids[0] ?? "missing";
    const secondId = ids[1] ?? ids[0] ?? "missing";
    let payload: unknown;
    const pasteIds = sources
      .filter((source) => source.kind === "paste")
      .map((source) => transcript.match(new RegExp(`EXCERPT id=(\\S+) source=${source.id}`))?.[1])
      .filter((id): id is string => Boolean(id));
    if (askingConflict && pasteIds.length >= 2) {
      payload = {
        claims: [],
        gaps: [],
        conflicts: [
          {
            topic: "Whether page scripts run",
            left: { text: "One selected text says page scripts always run.", excerptId: pasteIds[0] },
            right: { text: "Another selected text says page scripts do not run.", excerptId: pasteIds[1] },
          },
        ],
        note: null,
      };
    } else if (askingGap) {
      payload = {
        claims: [],
        gaps: ["These sources do not say which hosted model should be used, or what a private document contains."],
        conflicts: [],
        note: null,
      };
    } else if (stopCheck) {
      payload = { claims: [], gaps: ["The slow page was not read."], conflicts: [], note: null };
    } else if (/blocked/i.test(userText)) {
      payload = { claims: [], gaps: ["The blocked page was not read, so its contents are not cited."], conflicts: [], note: null };
    } else if (askingConflict) {
      payload = { claims: [], gaps: ["These sources do not establish two conflicting excerpts."], conflicts: [], note: null };
    } else {
      payload = {
        claims: [
          {
            text: "ALCE measures citation quality separately from fluency and correctness.",
            excerptIds: [citationId],
          },
          {
            text: "Readability parses a document into article text and does not itself run page scripts.",
            excerptIds: [secondId],
          },
        ],
        gaps: ["These sources do not name a model provider for this workspace."],
        conflicts: [],
        note: {
          title: "Citation support and article extraction",
          tags: ["research"],
          body: "ALCE measures citation quality separately from fluency and correctness. Readability parses a document into article text.",
        },
      };
    }
    finish(stream, assistant(chatModel, [{ type: "text", text: JSON.stringify(payload) }], "stop"));
    return stream;
  };
}

export async function fixtureFetch(url: string, fixtureDir: string, signal?: AbortSignal): Promise<PageFetchResult | null> {
  if (url === SLOW_URL) {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, 30_000);
      const onAbort = () => {
        clearTimeout(timer);
        reject(new DOMException("The operation was aborted.", "AbortError"));
      };
      if (signal?.aborted) onAbort();
      else signal?.addEventListener("abort", onAbort, { once: true });
    });
    return { ok: false, reason: "The slow page finished, which the stop check should not allow." };
  }
  if (url === BLOCKED_URL) {
    return { ok: false, reason: "The page responded with 403 and was not read. Paste the text or choose a local Markdown file instead.", blocked: true };
  }
  if (url === CITATION_URL) {
    const body = await readFile(path.join(fixtureDir, "citation-paper.html"), "utf8");
    return { ok: true, finalUrl: url, contentType: "text/html; charset=utf-8", body };
  }
  if (url === READABILITY_URL) {
    const body = await readFile(path.join(fixtureDir, "readability-readme.md"), "utf8");
    return { ok: true, finalUrl: url, contentType: "text/markdown; charset=utf-8", body };
  }
  return null;
}
