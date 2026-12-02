import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, readdir, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createAssistantMessageEventStream, type AssistantMessage, type Model } from "@earendil-works/pi-ai";
import { presentUsage } from "../src/shared/cost.js";
import { renderNote } from "../src/shared/note.js";
import { presentAnswer } from "../src/shared/present.js";
import type { ExcerptRecord } from "../src/shared/types.js";
import { createApp, loadConfig } from "../src/server/app.js";
import { createReadTool, createResearchAgent, TurnBudget } from "../src/server/agent.js";
import { extractArticle } from "../src/server/extract.js";
import { fetchPublicPage } from "../src/server/fetch-page.js";
import { FileAccessError, readMarkdownFile, resolveEligibleFile, writeNewNote } from "../src/server/files.js";
import { CITATION_URL, fixtureFetch, READABILITY_URL } from "../src/server/fixture.js";
import { isPrivateAddress } from "../src/server/public-url.js";
import { createTavilySearch } from "../src/server/search.js";
import { SessionStore } from "../src/server/session-store.js";

const ABSTRACT = "We propose ALCE, the first benchmark for Automatic LLMs' Citation Evaluation.";
const CITATION_QUALITY = "fluency, correctness, and citation quality";
const READABILITY_SENTENCE = "To parse a document, you must create a new `Readability` object from a DOM document object, and then call the [`parse()`](#parse) method.";

const excerpt: ExcerptRecord = {
  id: "ex_checked",
  sourceId: "src_paper",
  title: "Enabling Large Language Models to Generate Text with Citations",
  kind: "web",
  locator: CITATION_URL,
  heading: "Start",
  startLine: 1,
  endLine: 4,
  text: `${ABSTRACT} We develop automatic metrics along three dimensions—${CITATION_QUALITY}.`,
};

test("uninspected references never render as citations", () => {
  const presented = presentAnswer(
    JSON.stringify({
      claims: [
        { text: ABSTRACT, excerptIds: ["ex_checked"] },
        { text: "The paper proves every citation is factually correct.", excerptIds: ["ex_missing"] },
      ],
      gaps: ["The paper does not name this workspace's model provider."],
      conflicts: [
        {
          topic: "Missing side",
          left: { text: ABSTRACT, excerptId: "ex_checked" },
          right: { text: "A source that was not read.", excerptId: "ex_missing" },
        },
      ],
    }),
    [excerpt],
  );
  assert.equal(presented.claims[0]?.grounded, true);
  assert.deepEqual(presented.claims[0]?.excerptIds, ["ex_checked"]);
  assert.equal(presented.claims[1]?.grounded, false);
  assert.deepEqual(presented.claims[1]?.excerptIds, []);
  assert.equal(presented.conflicts.length, 0);
  assert.equal(presented.gaps[0], "The paper does not name this workspace's model provider.");
});

test("checked excerpts from the citation paper and Readability documentation survive extraction", async () => {
  const fixtureDir = path.resolve("tests/fixtures");
  const paper = await fixtureFetch(CITATION_URL, fixtureDir);
  const readme = await fixtureFetch(READABILITY_URL, fixtureDir);
  assert.equal(paper?.ok, true);
  assert.equal(readme?.ok, true);
  if (!paper?.ok || !readme?.ok) return;
  const article = extractArticle(paper.body, CITATION_URL);
  assert.ok(!("reason" in article));
  if ("reason" in article) return;
  assert.ok(article.markdown.includes(ABSTRACT));
  assert.ok(article.markdown.includes("citation quality"));
  assert.ok(readme.body.includes(READABILITY_SENTENCE));
  assert.ok(readme.body.includes("Sanitizing unsafe content out of the input is explicitly not something we aim to do"));
});

test("tool dispatch stops at the configured cap before an extra call, and failures count", async () => {
  let calls = 0;
  const model: Model<"openai-completions"> = {
    id: "local",
    name: "Local",
    api: "openai-completions",
    provider: "local-check",
    baseUrl: "https://example.invalid",
    reasoning: false,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 1000,
    maxTokens: 100,
  };
  const tool = createReadTool(
    [{ id: "src_a", kind: "paste", title: "Note", locator: "Pasted text", text: "Hello" }],
    async () => {
      calls += 1;
      throw new Error("read failed");
    },
    async () => undefined,
  );
  const budget = new TurnBudget(2);
  const agent = createResearchAgent({
    model,
    budget,
    tool,
    systemPrompt: "test",
    prior: [],
    streamFn: () => {
      const stream = createAssistantMessageEventStream();
      const message: AssistantMessage = {
        role: "assistant",
        content: [1, 2, 3].map((id) => ({ type: "toolCall" as const, id: `call_${id}`, name: "read_source", arguments: { sourceId: "src_a" } })),
        api: model.api,
        provider: model.provider,
        model: model.id,
        stopReason: "toolUse",
        timestamp: Date.now(),
        usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.02, totalFromProvider: true } },
      };
      stream.push({ type: "done", reason: "toolUse", message });
      return stream;
    },
  });
  await agent.prompt("Read the source");
  assert.equal(calls, 2);
  assert.equal(budget.used, 2);
});

test("out-of-folder reads, symlinks, and session files are denied", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "knowledge-"));
  const outside = await mkdtemp(path.join(tmpdir(), "outside-"));
  await writeFile(path.join(root, "note.md"), "# Note\n\nA local paragraph.");
  await mkdir(path.join(root, "_sessions"));
  await writeFile(path.join(root, "_sessions", "secret.md"), "session");
  await symlink(path.join(outside, "secret.md"), path.join(root, "linked.md"));
  await writeFile(path.join(outside, "secret.md"), "outside");
  const readable = await readMarkdownFile(root, "note.md");
  assert.equal(readable.title, "Note");
  await assert.rejects(() => resolveEligibleFile(root, "../outside/secret.md"), FileAccessError);
  await assert.rejects(() => resolveEligibleFile(root, "linked.md"), FileAccessError);
  await assert.rejects(() => resolveEligibleFile(root, "_sessions/secret.md"), FileAccessError);
  await assert.rejects(() => resolveEligibleFile(root, path.join(outside, "secret.md")), FileAccessError);
});

test("a blocked page is not treated as read, and a private redirect is refused", async () => {
  const blocked = await fetchPublicPage("https://example.com/blocked", {
    lookup: async () => ["93.184.216.34"],
    fetchImpl: async () => new Response("secret page", { status: 403 }),
  });
  assert.equal(blocked.ok, false);
  if (!blocked.ok) assert.match(blocked.reason, /was not read/);
  let requested = "";
  const redirected = await fetchPublicPage("https://example.com/start", {
    lookup: async () => ["93.184.216.34"],
    fetchImpl: async (url) => {
      requested = url;
      return new Response(null, { status: 302, headers: { location: "http://127.0.0.1/secret" } });
    },
  });
  assert.equal(redirected.ok, false);
  assert.equal(requested, "https://example.com/start");
  assert.equal(isPrivateAddress("10.1.2.3"), true);
  assert.equal(isPrivateAddress("93.184.216.34"), false);
});

test("search sends only the entered query through the adapter", async () => {
  let body = "";
  const search = createTavilySearch("tavily-test-key", async (_url, init) => {
    body = String(init?.body ?? "");
    return new Response(JSON.stringify({ results: [{ title: "ALCE", url: "https://ar5iv.labs.arxiv.org/html/2305.14627", content: "citation quality" }] }));
  }, async () => ["93.184.216.34"]);
  const hits = await search.search("citation quality");
  const parsed = JSON.parse(body) as { query?: string; api_key?: string };
  assert.equal(parsed.query, "citation quality");
  assert.equal(parsed.api_key, "tavily-test-key");
  assert.equal(JSON.stringify(hits).includes("tavily-test-key"), false);
  assert.equal(hits[0]?.url, "https://ar5iv.labs.arxiv.org/html/2305.14627");
});

test("preview does not write, and save creates one new note without overwriting", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "knowledge-notes-"));
  const config = loadConfig({ KNOWLEDGE_DIR: root, KNOWLEDGE_AGENT_FIXTURE: "1", MAX_TOOL_CALLS: "12" });
  const app = createApp(config);
  const created = await app.request("/api/sessions", { method: "POST" });
  const session = (await created.json()) as { id: string };
  await app.request(`/api/sessions/${session.id}/sources`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ kind: "paste", title: "Pasted text", text: ABSTRACT }),
  });
  const before = (await readdir(root)).filter((name) => name.endsWith(".md"));
  const preview = await app.request(`/api/sessions/${session.id}/notes/preview`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ title: "Citation note", tags: ["research"], body: ABSTRACT }),
  });
  const previewBody = (await preview.json()) as { previewId: string; markdown: string; written: boolean };
  const afterPreview = (await readdir(root)).filter((name) => name.endsWith(".md"));
  assert.deepEqual(afterPreview, before);
  assert.equal(previewBody.written, false);
  assert.match(previewBody.markdown, /title: Citation note/);
  assert.match(previewBody.markdown, /tags:\n {2}- research/);
  assert.match(previewBody.markdown, /sources:\n {2}- Pasted text/);
  const saved = await app.request(`/api/sessions/${session.id}/notes`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ title: "Citation note", tags: ["research"], body: ABSTRACT, previewId: previewBody.previewId }),
  });
  assert.equal(saved.status, 200);
  const notes = (await readdir(root)).filter((name) => name.endsWith(".md"));
  assert.deepEqual(notes, ["citation-note.md"]);
  const again = await app.request(`/api/sessions/${session.id}/notes/preview`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ title: "Citation note", tags: ["research"], body: "replacement" }),
  });
  const againBody = (await again.json()) as { previewId: string };
  const refused = await app.request(`/api/sessions/${session.id}/notes`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ title: "Citation note", tags: ["research"], body: "replacement", previewId: againBody.previewId }),
  });
  assert.equal(refused.status, 409);
  assert.equal(await readFile(path.join(root, "citation-note.md"), "utf8"), previewBody.markdown);
});

test("a reopened session log restores the inspected excerpt and omits secrets", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "knowledge-log-"));
  const secret = "sk-test-secret-value";
  const store = new SessionStore(root);
  const session = await store.create("session-12345678", 12);
  const saved: ExcerptRecord = { ...excerpt, text: "Inspected paragraph about citation quality." };
  await store.append(session.id, { type: "excerpt", excerpt: saved });
  const loaded = await store.load(session.id);
  assert.equal(loaded.excerpts[0]?.text, "Inspected paragraph about citation quality.");

  const app = createApp(loadConfig({ KNOWLEDGE_DIR: root, OPENROUTER_API_KEY: secret, KNOWLEDGE_AGENT_FIXTURE: "1" }));
  const created = await app.request("/api/sessions", { method: "POST" });
  const createdBody = (await created.json()) as { id: string };
  const added = await app.request(`/api/sessions/${createdBody.id}/sources`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ kind: "paste", title: "Secret paste", text: `The key is ${secret}` }),
  });
  assert.equal(added.status, 200);
  const raw = await readFile(path.join(root, "_sessions", `${createdBody.id}.jsonl`), "utf8");
  assert.equal(raw.includes(secret), false);
  assert.match(raw, /\[redacted\]/);
});

test("cost labels distinguish provider-reported, estimated, and unavailable", () => {
  assert.equal(presentUsage({ input: 3, output: 4, totalTokens: 7, cost: { total: 0.02, totalFromProvider: true } }).costKind, "provider-reported");
  assert.equal(presentUsage({ input: 3, output: 4, totalTokens: 7, cost: { total: 0.01, totalFromProvider: false } }).costKind, "estimated");
  assert.equal(presentUsage({ input: 3, output: 4, totalTokens: 7 }).costKind, "unavailable");
});

test("note rendering keeps the required frontmatter", () => {
  const markdown = renderNote({
    title: "Citation note",
    created: "2023-05-23",
    tags: ["research"],
    sources: [CITATION_URL],
    body: ABSTRACT,
  });
  assert.equal(
    markdown,
    `---\ntitle: Citation note\ncreated: 2023-05-23\ntags:\n  - research\nsources:\n  - "${CITATION_URL}"\n---\n\n${ABSTRACT}\n`,
  );
});

test("writeNewNote refuses an existing file", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "knowledge-write-"));
  await writeNewNote(root, "citation-note.md", "first\n");
  await assert.rejects(() => writeNewNote(root, "citation-note.md", "second\n"), /Nothing was overwritten/);
  assert.equal(await readFile(path.join(root, "citation-note.md"), "utf8"), "first\n");
});

test("missing configuration is explained without exposing keys", async () => {
  const app = createApp(loadConfig({}));
  const response = await app.request("/api/status");
  const body = (await response.json()) as { missing: string[]; openrouterConfigured: boolean };
  assert.equal(body.openrouterConfigured, false);
  assert.match(body.missing.join(" "), /OPENROUTER_API_KEY/);
  assert.equal(JSON.stringify(body).includes("sk-"), false);
});

