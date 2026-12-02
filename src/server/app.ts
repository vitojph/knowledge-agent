import { randomUUID } from "node:crypto";
import path from "node:path";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { serveStatic } from "@hono/node-server/serve-static";
import { createModels, type Model } from "@earendil-works/pi-ai";
import { openrouterProvider } from "@earendil-works/pi-ai/providers/openrouter";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { noteFilename, renderNote } from "../shared/note.js";
import { DEFAULT_TOOL_CAP, MAX_TOOL_CAP, MIN_TOOL_CAP, type ModelChoice, type SearchHit, type SessionView, type SourceRecord, type StatusView } from "../shared/types.js";
import { runTurn } from "./agent.js";
import { fetchPublicPage, type FetchLike } from "./fetch-page.js";
import { FileAccessError, listMarkdownFiles, writeNewNote } from "./files.js";
import { BLOCKED_URL, CITATION_URL, createFixtureStream, FIXTURE_MODEL_ID, fixtureFetch, fixtureModel, READABILITY_URL, SLOW_URL } from "./fixture.js";
import { MAX_PASTE_CHARS } from "./limits.js";
import { buildSystemPrompt, loadBriefWorkflow, workflowFor } from "./prompt.js";
import { assertPublicHttps, type DnsLookup } from "./public-url.js";
import { createTavilySearch, type SearchAdapter } from "./search.js";
import { CONTEXT_NOTICE, SessionStore, type SessionData } from "./session-store.js";

export type AppConfig = {
  knowledgeDir: string | null;
  openrouterConfigured: boolean;
  tavilyConfigured: boolean;
  fixtureMode: boolean;
  fixtureDir: string;
  defaultToolCap: number;
  clientDir: string | null;
  secrets: string[];
};

type Preview = { sessionId: string; filename: string; markdown: string };

export type AppDeps = {
  search?: SearchAdapter;
  fetchImpl?: FetchLike;
  lookup?: DnsLookup;
  models?: ReturnType<typeof createModels>;
  streamFn?: StreamFn;
};

const runs = new Map<string, { abort: () => void }>();

function clampCap(value: number, fallback: number): number {
  if (!Number.isInteger(value)) return fallback;
  return Math.min(MAX_TOOL_CAP, Math.max(MIN_TOOL_CAP, value));
}

export function providerNotice(config: AppConfig): string {
  if (config.fixtureMode) {
    return "This check model stays on this computer. It does not send the question, chat, or excerpts to OpenRouter.";
  }
  return "OpenRouter receives the question, earlier messages in this session, and excerpts from the sources you selected. Notes and session files stay on this computer. Search receives only the public query you enter.";
}

export function statusView(config: AppConfig): StatusView {
  const missing: string[] = [];
  if (!config.fixtureMode && !config.openrouterConfigured) {
    missing.push("OpenRouter is not configured. Set OPENROUTER_API_KEY in the server environment, then restart. No question is sent until then.");
  }
  if (!config.tavilyConfigured) {
    missing.push("Search is not configured. Set TAVILY_API_KEY in the server environment. You can still add page links, Markdown files, or pasted text.");
  }
  if (!config.knowledgeDir) {
    missing.push("The knowledge folder is not configured. Set KNOWLEDGE_DIR to a folder outside this project. Notes and local Markdown stay unavailable until then.");
  }
  return {
    openrouterConfigured: config.openrouterConfigured,
    tavilyConfigured: config.tavilyConfigured,
    knowledgeDirConfigured: Boolean(config.knowledgeDir),
    fixtureMode: config.fixtureMode,
    providerName: config.fixtureMode ? "This computer" : "OpenRouter",
    providerNotice: providerNotice(config),
    missing,
    maxToolCalls: config.defaultToolCap,
  };
}

function toView(session: SessionData): SessionView {
  return {
    id: session.id,
    created: session.created,
    maxToolCalls: session.maxToolCalls,
    toolCallsUsed: session.traces.length,
    sources: session.sources,
    excerpts: session.excerpts,
    messages: session.messages,
    traces: session.traces,
    usage: session.usage,
    contextNotice: CONTEXT_NOTICE,
  };
}

function redact(text: string, secrets: string[]): string {
  let output = text;
  for (const secret of secrets) {
    if (secret.length >= 8) output = output.split(secret).join("[redacted]");
  }
  return output;
}

function requireDir(config: AppConfig): string {
  if (!config.knowledgeDir) throw new HttpError(400, "The knowledge folder is not configured. Set KNOWLEDGE_DIR to a folder outside this project.");
  return config.knowledgeDir;
}

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export function createApp(config: AppConfig, deps: AppDeps = {}) {
  const app = new Hono();
  const store = config.knowledgeDir ? new SessionStore(config.knowledgeDir) : null;
  const previews = new Map<string, Preview>();
  const searchResults = new Map<string, SearchHit[]>();
  const models = deps.models ?? createModels();
  if (!deps.models) models.setProvider(openrouterProvider());
  const search = deps.search ?? (config.tavilyConfigured ? createTavilySearch(process.env.TAVILY_API_KEY ?? "", deps.fetchImpl, deps.lookup) : null);

  app.use("*", async (c, next) => {
    const host = (c.req.header("host") ?? "").replace(/:\d+$/, "");
    if (host && host !== "127.0.0.1" && host !== "localhost" && host !== "[::1]") {
      return c.json({ error: "This workspace is only served on this computer." }, 403);
    }
    await next();
  });

  app.onError((error, c) => {
    const status = (error instanceof HttpError ? error.status : 500) as 400 | 403 | 404 | 409 | 500;
    const message = error instanceof HttpError ? error.message : "The workspace could not complete that request.";
    return c.json({ error: message }, status);
  });

  app.get("/api/status", (c) => c.json(statusView(config)));

  app.get("/api/models", (c) => {
    const choices: ModelChoice[] = [];
    if (config.fixtureMode) {
      choices.push({ id: FIXTURE_MODEL_ID, name: "Local check model", provider: "This computer", toolCapable: true });
    }
    if (config.openrouterConfigured) {
      for (const model of models.getModels("openrouter")) {
        if (!model.input.includes("text") || model.contextWindow <= 0) continue;
        choices.push({ id: model.id, name: model.name, provider: "OpenRouter", toolCapable: true });
      }
    }
    return c.json({ models: choices, providerNotice: providerNotice(config) });
  });

  app.get("/api/files", async (c) => {
    const root = requireDir(config);
    return c.json({ files: await listMarkdownFiles(root) });
  });

  app.get("/api/sessions", async (c) => {
    if (!store) throw new HttpError(400, "The knowledge folder is not configured. Set KNOWLEDGE_DIR to a folder outside this project.");
    return c.json({ sessions: await store.list(), contextNotice: CONTEXT_NOTICE });
  });

  app.post("/api/sessions", async (c) => {
    if (!store) throw new HttpError(400, "The knowledge folder is not configured. Set KNOWLEDGE_DIR to a folder outside this project.");
    const id = randomUUID();
    const session = await store.create(id, config.defaultToolCap);
    return c.json(toView(session), 201);
  });

  app.get("/api/sessions/:id", async (c) => {
    if (!store) throw new HttpError(400, "The knowledge folder is not configured.");
    try {
      return c.json(toView(await store.load(c.req.param("id"))));
    } catch {
      throw new HttpError(404, "That session was not found.");
    }
  });

  app.patch("/api/sessions/:id", async (c) => {
    if (!store) throw new HttpError(400, "The knowledge folder is not configured.");
    const session = await store.load(c.req.param("id"));
    const body = await c.req.json().catch(() => ({}));
    const maxToolCalls = clampCap(Number(body.maxToolCalls), session.maxToolCalls);
    session.maxToolCalls = maxToolCalls;
    await store.append(session.id, { type: "cap", maxToolCalls });
    return c.json(toView(session));
  });

  app.post("/api/sessions/:id/search", async (c) => {
    if (!store || !search) throw new HttpError(400, "Search is not configured. Set TAVILY_API_KEY in the server environment.");
    const session = await store.load(c.req.param("id"));
    const body = await c.req.json().catch(() => ({}));
    const query = typeof body.query === "string" ? body.query.trim() : "";
    if (!query) throw new HttpError(400, "Enter a public search query first.");
    const hits = await search.search(query);
    session.searchHits = hits;
    searchResults.set(session.id, hits);
    return c.json({ hits });
  });

  app.post("/api/sessions/:id/sources", async (c) => {
    if (!store) throw new HttpError(400, "The knowledge folder is not configured.");
    const session = await store.load(c.req.param("id"));
    const body = await c.req.json().catch(() => ({}));
    const source = await sourceFromBody(body, config, searchResults.get(session.id) ?? []);
    session.sources.push(source);
    await store.append(session.id, { type: "source", source: { ...source, text: source.text ? redact(source.text, config.secrets) : undefined } });
    return c.json({ source, session: toView(await store.load(session.id)) });
  });

  app.post("/api/sessions/:id/turns", async (c) => {
    if (!store) throw new HttpError(400, "The knowledge folder is not configured.");
    const id = c.req.param("id");
    if (runs.has(id)) throw new HttpError(409, "A question is already running. Stop it before asking another.");
    const session = await store.load(id);
    const body = await c.req.json().catch(() => ({}));
    const text = typeof body.text === "string" ? body.text.trim() : "";
    const modelId = typeof body.modelId === "string" ? body.modelId : "";
    if (!text) throw new HttpError(400, "Enter a question first.");
    if (!modelId) throw new HttpError(400, "Select a model before sending.");
    const selected = resolveModel(config, models, modelId);
    if (!selected) throw new HttpError(400, "That model is not available. Select a configured tool-capable model.");
    if (session.sources.length === 0) throw new HttpError(400, "Select a page, Markdown file, or pasted text before asking.");

    const brief = await loadBriefWorkflow();
    const systemPrompt = redact(buildSystemPrompt(session.sources, session.excerpts, workflowFor(text, brief)), config.secrets);
    const streamFn = config.fixtureMode && modelId === FIXTURE_MODEL_ID ? createFixtureStream(session.sources) : (deps.streamFn ?? models.streamSimple.bind(models));

    return streamSSE(c, async (stream) => {
      const controller = new AbortController();
      const active = { abort: () => controller.abort() };
      runs.set(id, active);
      stream.onAbort(() => controller.abort());
      try {
        await runTurn({
          session,
          store,
          text: redact(text, config.secrets),
          model: selected,
          streamFn,
          getApiKey: (provider) => (provider === "openrouter" ? process.env.OPENROUTER_API_KEY : undefined),
          systemPrompt,
          knowledgeDir: config.knowledgeDir ?? "",
          fetchPage: (url, signal) => fetchForTurn(url, signal, config, deps),
          signal: controller.signal,
          registerAbort: (abort) => {
            active.abort = () => {
              controller.abort();
              abort();
            };
          },
          onEvent: async (event, data) => {
            await stream.writeSSE({ event, data: JSON.stringify(data) });
          },
        });
      } finally {
        runs.delete(id);
      }
    });
  });

  app.post("/api/sessions/:id/stop", (c) => {
    const active = runs.get(c.req.param("id"));
    if (!active) return c.json({ stopped: false, message: "Nothing is running." });
    active.abort();
    return c.json({ stopped: true });
  });

  app.post("/api/sessions/:id/notes/preview", async (c) => {
    if (!store) throw new HttpError(400, "The knowledge folder is not configured.");
    const session = await store.load(c.req.param("id"));
    const draft = noteDraft(await c.req.json().catch(() => ({})), session, config.secrets);
    const previewId = randomUUID();
    previews.set(previewId, { sessionId: session.id, filename: draft.filename, markdown: draft.markdown });
    return c.json({ previewId, filename: draft.filename, markdown: draft.markdown, written: false });
  });

  app.post("/api/sessions/:id/notes", async (c) => {
    if (!store) throw new HttpError(400, "The knowledge folder is not configured.");
    const session = await store.load(c.req.param("id"));
    const body = await c.req.json().catch(() => ({}));
    const preview = previews.get(String(body.previewId ?? ""));
    const draft = noteDraft(body, session, config.secrets);
    if (!preview || preview.sessionId !== session.id || preview.markdown !== draft.markdown || preview.filename !== draft.filename) {
      throw new HttpError(400, "Preview the note again before saving. Nothing was written.");
    }
    try {
      await writeNewNote(requireDir(config), draft.filename, draft.markdown);
    } catch (error) {
      if (error instanceof FileAccessError) throw new HttpError(409, error.message);
      throw error;
    }
    previews.delete(String(body.previewId));
    return c.json({ filename: draft.filename, written: true });
  });

  if (config.clientDir) {
    const relativeClient = path.isAbsolute(config.clientDir) ? path.relative(process.cwd(), config.clientDir) : config.clientDir;
    if (!relativeClient.startsWith("..")) app.use("/*", serveStatic({ root: relativeClient }));
  }

  return app;
}

async function sourceFromBody(body: Record<string, unknown>, config: AppConfig, hits: SearchHit[]): Promise<SourceRecord> {
  const kind = body.kind;
  if (kind === "link") {
    const url = await assertPublicHttps(String(body.url ?? ""));
    return { id: `src_${randomUUID().slice(0, 8)}`, kind: "web", title: url.hostname, locator: url.toString() };
  }
  if (kind === "search") {
    const url = String(body.url ?? "");
    if (!hits.some((hit) => hit.url === url)) throw new HttpError(400, "Choose a result from the search you just ran.");
    await assertPublicHttps(url);
    const hit = hits.find((item) => item.url === url);
    return { id: `src_${randomUUID().slice(0, 8)}`, kind: "web", title: hit?.title ?? url, locator: url };
  }
  if (kind === "file") {
    const root = requireDir(config);
    const files = await listMarkdownFiles(root);
    const relative = String(body.path ?? "");
    if (!files.some((file) => file.relative === relative)) throw new HttpError(400, "Choose a Markdown file in the knowledge folder.");
    const { readMarkdownFile } = await import("./files.js");
    const file = await readMarkdownFile(root, relative);
    return { id: `src_${randomUUID().slice(0, 8)}`, kind: "file", title: file.title, locator: relative, text: file.text };
  }
  if (kind === "paste") {
    const text = String(body.text ?? "");
    if (!text.trim()) throw new HttpError(400, "Paste some text first.");
    if (text.length > MAX_PASTE_CHARS) throw new HttpError(400, "That paste is too long. Paste a shorter excerpt.");
    const title = String(body.title ?? "Pasted text").slice(0, 120) || "Pasted text";
    return { id: `src_${randomUUID().slice(0, 8)}`, kind: "paste", title, locator: "Pasted text", text };
  }
  throw new HttpError(400, "Choose a page link, search result, Markdown file, or pasted text.");
}

function noteDraft(body: Record<string, unknown>, session: SessionData, secrets: string[]): { filename: string; markdown: string } {
  const title = typeof body.title === "string" ? body.title.trim() : "";
  const noteBody = typeof body.body === "string" ? body.body.trim() : "";
  const tags = Array.isArray(body.tags) ? body.tags.filter((tag): tag is string => typeof tag === "string" && tag.trim().length > 0).map((tag) => tag.trim()) : ["research"];
  if (!title || !noteBody) throw new HttpError(400, "A note needs a title and body.");
  const filename = noteFilename(title);
  if (!filename) throw new HttpError(400, "Use a title that can become a file name.");
  const created = new Date().toISOString().slice(0, 10);
  const inspected = new Set(session.excerpts.map((excerpt) => excerpt.sourceId));
  const sources = session.sources
    .filter((source) => source.kind === "paste" || inspected.has(source.id))
    .map((source) => (source.kind === "web" ? source.locator : source.kind === "file" ? source.locator : "Pasted text"));
  const markdown = redact(renderNote({ title, created, tags, sources, body: noteBody }), secrets);
  return { filename, markdown };
}

function resolveModel(config: AppConfig, models: ReturnType<typeof createModels>, modelId: string): Model<any> | null {
  if (config.fixtureMode && modelId === FIXTURE_MODEL_ID) return fixtureModel();
  if (!config.openrouterConfigured) return null;
  return models.getModel("openrouter", modelId) ?? null;
}

async function fetchForTurn(url: string, signal: AbortSignal | undefined, config: AppConfig, deps: AppDeps) {
  try {
    if (config.fixtureMode) {
      const fixture = await fixtureFetch(url, config.fixtureDir, signal);
      if (fixture) return fixture;
    }
    return await fetchPublicPage(url, { signal, fetchImpl: deps.fetchImpl, lookup: deps.lookup });
  } catch (error) {
    if (signal?.aborted || (error instanceof Error && error.name === "AbortError")) {
      return { ok: false as const, reason: "The read was stopped before the page was retrieved." };
    }
    throw error;
  }
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const cap = Number(env.MAX_TOOL_CALLS ?? DEFAULT_TOOL_CAP);
  const secrets = [env.OPENROUTER_API_KEY, env.TAVILY_API_KEY].filter((value): value is string => Boolean(value && value.length >= 8));
  return {
    knowledgeDir: env.KNOWLEDGE_DIR?.trim() || null,
    openrouterConfigured: Boolean(env.OPENROUTER_API_KEY?.trim()),
    tavilyConfigured: Boolean(env.TAVILY_API_KEY?.trim()),
    fixtureMode: env.KNOWLEDGE_AGENT_FIXTURE === "1",
    fixtureDir: env.KNOWLEDGE_AGENT_FIXTURE_DIR?.trim() || path.resolve(process.cwd(), "tests", "fixtures"),
    defaultToolCap: clampCap(cap, DEFAULT_TOOL_CAP),
    clientDir: env.KNOWLEDGE_AGENT_CLIENT_DIR?.trim() || null,
    secrets,
  };
}

export const fixtureUrls = { SLOW_URL, BLOCKED_URL, CITATION_URL, READABILITY_URL };
