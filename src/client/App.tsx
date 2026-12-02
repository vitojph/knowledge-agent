import { useEffect, useMemo, useState } from "react";
import type { ExcerptRecord, ModelChoice, PresentedAnswer, SearchHit, SessionView, StatusView } from "@shared/types";
import { costLabel } from "@shared/cost";
import { addSource, ask, createSession, getModels, getStatus, listFiles, listSessions, loadSession, previewNote, saveNote, search, setToolCap, stopTurn } from "./api";

type Preview = { previewId: string; filename: string; markdown: string; title: string; tags: string; body: string };

export function App() {
  const [status, setStatus] = useState<StatusView | null>(null);
  const [models, setModels] = useState<ModelChoice[]>([]);
  const [modelId, setModelId] = useState("");
  const [modelFilter, setModelFilter] = useState("");
  const [session, setSession] = useState<SessionView | null>(null);
  const [sessions, setSessions] = useState<{ id: string; created: string }[]>([]);
  const [files, setFiles] = useState<{ relative: string; title: string }[]>([]);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [link, setLink] = useState("");
  const [filePath, setFilePath] = useState("");
  const [paste, setPaste] = useState("");
  const [question, setQuestion] = useState("");
  const [running, setRunning] = useState(false);
  const [statusLine, setStatusLine] = useState("");
  const [error, setError] = useState("");
  const [openExcerpt, setOpenExcerpt] = useState<ExcerptRecord | null>(null);
  const [blocked, setBlocked] = useState<string[]>([]);
  const [preview, setPreview] = useState<Preview | null>(null);


  async function refreshSessions(current?: SessionView) {
    const listed = await listSessions();
    setSessions(listed.sessions);
    if (current) setSession(current);
  }

  useEffect(() => {
    void (async () => {
      const nextStatus = await getStatus();
      setStatus(nextStatus);
      const modelList = await getModels();
      setModels(modelList.models);
      if (modelList.models[0]) setModelId(modelList.models[0].id);
      if (!nextStatus.knowledgeDirConfigured) return;
      const listed = await listSessions();
      setSessions(listed.sessions);
      if (listed.sessions[0]) setSession(await loadSession(listed.sessions[0].id));
      else {
        const created = await createSession();
        setSession(created);
        setSessions([{ id: created.id, created: created.created }]);
      }
      setFiles((await listFiles()).files);
    })().catch((reason: Error) => setError(reason.message));
  }, []);

  const visibleModels = useMemo(() => {
    const needle = modelFilter.trim().toLowerCase();
    return models.filter((model) => !needle || `${model.name} ${model.id}`.toLowerCase().includes(needle)).slice(0, 40);
  }, [models, modelFilter]);

  const proposedNote = [...(session?.messages ?? [])].reverse().find((message) => message.answer?.note)?.answer?.note;

  async function withSession(action: (id: string) => Promise<void>) {
    if (!session) return;
    setError("");
    try {
      await action(session.id);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "That action failed.");
    }
  }

  function applySession(next: SessionView) {
    setSession(next);
  }

  async function send() {
    if (!session || !modelId || !question.trim()) return;
    setRunning(true);
    setBlocked([]);
    setStatusLine("Reading selected sources.");
    const controller = new AbortController();
    const text = question;
    setQuestion("");
    try {
      await ask(session.id, modelId, text, (event) => {
        if (event.event === "status") setStatusLine(event.data.text);
        if (event.event === "tool" && event.data.phase === "start") setStatusLine("Reading a source.");
        if (event.event === "tool" && event.data.phase === "end" && event.data.blocked) {
          setBlocked((current) => [...current, event.data.outcome]);
        }
        if (event.event === "stopped") setStatusLine(event.data.text);
        if (event.event === "limit") setStatusLine(`Stopped at ${event.data.cap} tool calls. No further tools were run.`);
        if (event.event === "error") setError(event.data.message);
      }, controller.signal);
      applySession(await loadSession(session.id));
    } catch (reason) {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "The question was not sent.");
      applySession(await loadSession(session.id));
    } finally {
      setRunning(false);
    }
    void controller;
  }

  async function stop() {
    if (!session) return;
    await stopTurn(session.id);
    setStatusLine("Stopping.");
  }

  return (
    <div className="app">
      <header>
        <div>
          <h1>Knowledge agent</h1>
          <p>On this computer</p>
        </div>
        <div className="header-controls">
          <label>
            Session
            <select
              id="session"
              value={session?.id ?? ""}
              onChange={(event) => {
                void loadSession(event.target.value).then(applySession).catch((reason: Error) => setError(reason.message));
              }}
            >
              {sessions.map((item) => (
                <option key={item.id} value={item.id}>{item.created.slice(0, 16).replace("T", " ")}</option>
              ))}
            </select>
          </label>
          <button type="button" onClick={() => void withSession(async () => { const created = await createSession(); applySession(created); await refreshSessions(created); })}>New session</button>
          <label>
            Tool call limit
            <input
              id="tool-cap"
              type="number"
              min={1}
              max={24}
              value={session?.maxToolCalls ?? status?.maxToolCalls ?? 12}
              onChange={(event) => {
                const maxToolCalls = Number(event.target.value);
                if (!session) return;
                void setToolCap(session.id, maxToolCalls).then(applySession);
              }}
            />
          </label>
        </div>
      </header>
      {status && <p id="provider-notice" className="notice" role="status">{status.providerNotice}</p>}
      {status && status.missing.length > 0 && (
        <ul className="missing">
          {status.missing.map((item) => <li key={item}>{item}</li>)}
        </ul>
      )}
      {session && <p className="context-notice">{session.contextNotice}</p>}
      <main className="workspace">
        <section className="panel" aria-label="Sources">
          <h2>Sources</h2>
          <div className="stack">
            <label htmlFor="search-query">Public search query</label>
            <div className="row">
              <input id="search-query" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search public pages" />
              <button type="button" id="search" disabled={!status?.tavilyConfigured} onClick={() => void withSession(async (id) => setHits((await search(id, query)).hits))}>Search</button>
            </div>
            {hits.length > 0 && (
              <ul className="hit-list">
                {hits.map((hit) => (
                  <li key={hit.url}>
                    <strong>{hit.title}</strong>
                    <p className="muted">{hit.snippet}</p>
                    <button type="button" onClick={() => void withSession(async (id) => applySession((await addSource(id, { kind: "search", url: hit.url })).session))}>Use this result</button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="stack">
            <label htmlFor="link">Page link</label>
            <div className="row">
              <input id="link" value={link} onChange={(event) => setLink(event.target.value)} placeholder="https://" />
              <button type="button" id="add-link" onClick={() => void withSession(async (id) => { applySession((await addSource(id, { kind: "link", url: link })).session); setLink(""); })}>Add</button>
            </div>
          </div>
          <div className="stack">
            <label htmlFor="file">Markdown file</label>
            <div className="row">
              <select id="file" value={filePath} onChange={(event) => setFilePath(event.target.value)}>
                <option value="">Choose</option>
                {files.map((file) => <option key={file.relative} value={file.relative}>{file.title}</option>)}
              </select>
              <button type="button" id="add-file" disabled={!filePath} onClick={() => void withSession(async (id) => applySession((await addSource(id, { kind: "file", path: filePath })).session))}>Add</button>
            </div>
          </div>
          <div className="stack">
            <label htmlFor="paste">Pasted text</label>
            <textarea id="paste" value={paste} onChange={(event) => setPaste(event.target.value)} />
            <button type="button" id="add-paste" onClick={() => void withSession(async (id) => { applySession((await addSource(id, { kind: "paste", title: "Pasted text", text: paste })).session); setPaste(""); })}>Add paste</button>
          </div>
          <h2>Selected</h2>
          <ul className="source-list">
            {(session?.sources ?? []).map((source) => (
              <li key={source.id}><strong>{source.title}</strong><div className="muted">{source.kind === "paste" ? (source.text ?? "").slice(0, 120) : source.locator}</div></li>
            ))}
          </ul>
        </section>
        <section className="panel" aria-label="Conversation">
          <h2>Question</h2>
          <p className="muted">Tool call limit: {session?.maxToolCalls ?? 12} per question. Calls that fail count.</p>
          {error && <p className="error">{error}</p>}
          {statusLine && <p id="status-line" className="muted">{statusLine}</p>}
          <div className="message-list">
            {(session?.messages ?? []).map((message) => (
              <article className="message" key={message.id}>
                <h3>{message.role === "user" ? "You" : "Answer"}</h3>
                {message.role === "user" && <p>{message.text}</p>}
                {message.answer && <AnswerView answer={message.answer} excerpts={session?.excerpts ?? []} onOpen={setOpenExcerpt} />}
                {message.stopped && <p className="stopped" id="stopped">Stopped. In-flight work was cancelled. This does not undo provider usage already incurred.</p>}
                {message.limitReached && <p className="stopped">Stopped at {session?.maxToolCalls} tool calls. No further tools were run.</p>}
              </article>
            ))}
          </div>
          {blocked.length > 0 && (
            <div className="blocked" id="blocked">
              <h3>This page was not read</h3>
              {blocked.map((item) => <p key={item}>{item}</p>)}
            </div>
          )}
          {openExcerpt && (
            <div id="excerpt-panel" className="excerpt">
              <strong>{openExcerpt.title}</strong>
              <div className="muted">{openExcerpt.kind === "web" ? openExcerpt.locator : `${openExcerpt.heading}, lines ${openExcerpt.startLine}–${openExcerpt.endLine}`}</div>
              <p>{openExcerpt.text}</p>
              {openExcerpt.kind === "web" && <a href={openExcerpt.locator} target="_blank" rel="noreferrer">Open page</a>}
            </div>
          )}
          <form className="composer" onSubmit={(event) => { event.preventDefault(); void send(); }}>
            <label htmlFor="model-filter">Model</label>
            <input id="model-filter" value={modelFilter} onChange={(event) => setModelFilter(event.target.value)} placeholder="Filter tool-capable models" />
            <select id="model" value={modelId} onChange={(event) => setModelId(event.target.value)} required>
              <option value="">Select a model</option>
              {visibleModels.map((model) => <option key={model.id} value={model.id}>{model.name} · {model.provider}</option>)}
            </select>
            <label htmlFor="question">Question</label>
            <textarea id="question" value={question} onChange={(event) => setQuestion(event.target.value)} />
            <div className="composer-actions">
              <button type="button" onClick={() => setQuestion("/brief ")}>Use /brief</button>
              <div className="row">
                <button type="submit" id="send" className="primary" disabled={running || !modelId}>Send</button>
                <button type="button" id="stop" className="danger" disabled={!running} onClick={() => void stop()}>Stop</button>
              </div>
            </div>
          </form>
          <div className="composer-actions">
            <button type="button" id="preview-note" disabled={!proposedNote} onClick={() => void withSession(async (id) => {
              const title = proposedNote?.title ?? "Research note";
              const tags = proposedNote?.tags ?? ["research"];
              const body = proposedNote?.body ?? "";
              const result = await previewNote(id, { title, tags, body });
              setPreview({ ...result, title, tags: tags.join(", "), body });
            })}>Preview note</button>
          </div>
        </section>
        <section className="panel" aria-label="Trace">
          <h2>Trace</h2>
          <ul className="trace-list" id="trace">
            {(session?.traces ?? []).map((trace) => (
              <li key={trace.id}>
                <strong>{trace.toolName}</strong>
                <div className="muted">{Object.entries(trace.arguments).map(([key, value]) => `${key}: ${value}`).join(", ") || "No arguments"}</div>
                <p>{trace.isError ? "Not read" : "Inspected excerpt"}: {traceExcerpt(trace.outcome)}</p>
              </li>
            ))}
            {(session?.usage ?? []).map((usage, index) => (
              <li key={`usage-${index}`}>
                <strong>Tokens and cost</strong>
                <p>{usage.totalTokens ?? "—"} tokens. {costLabel(usage.costKind)}{usage.cost ? ` ${usage.cost}` : ""}.</p>
              </li>
            ))}
          </ul>
        </section>
      </main>
      {preview && (
        <dialog open aria-label="Note preview">
          <h2>Preview</h2>
          <p className="muted">{preview.filename} is not written yet.</p>
          <div className="dialog-actions">
            <button type="button" onClick={() => setPreview(null)}>Close</button>
            <button type="button" id="save-note" className="primary" disabled={!preview.previewId} onClick={() => void withSession(async (id) => {
              const tags = preview.tags.split(",").map((tag) => tag.trim()).filter(Boolean);
              await saveNote(id, { title: preview.title, tags, body: preview.body, previewId: preview.previewId });
              setPreview(null);
              setFiles((await listFiles()).files);
              setStatusLine("Saved one new note. Existing notes were left as they were.");
            })}>Save note</button>
          </div>
          <label htmlFor="note-title">Title</label>
          <input id="note-title" value={preview.title} onChange={(event) => setPreview({ ...preview, title: event.target.value, previewId: "" })} />
          <label htmlFor="note-tags">Tags</label>
          <input id="note-tags" value={preview.tags} onChange={(event) => setPreview({ ...preview, tags: event.target.value, previewId: "" })} />
          <label htmlFor="note-body">Body</label>
          <textarea id="note-body" value={preview.body} onChange={(event) => setPreview({ ...preview, body: event.target.value, previewId: "" })} />
          <pre id="note-markdown">{preview.markdown}</pre>
          <button type="button" onClick={() => void withSession(async (id) => {
            const tags = preview.tags.split(",").map((tag) => tag.trim()).filter(Boolean);
            const refreshed = await previewNote(id, { title: preview.title, tags, body: preview.body });
            setPreview({ ...preview, ...refreshed, tags: tags.join(", ") });
          })}>Update preview</button>
        </dialog>
      )}
    </div>
  );
}

function traceExcerpt(outcome: string): string {
  const text = (outcome.split("DATA:\n")[1] ?? outcome.replace(/^source=\S+\s*/, "")).replace(/\s+/g, " ").trim();
  return text.length > 180 ? `${text.slice(0, 177)}…` : text;
}

function AnswerView({ answer, excerpts, onOpen }: { answer: PresentedAnswer; excerpts: ExcerptRecord[]; onOpen: (excerpt: ExcerptRecord) => void }) {
  return (
    <div>
      {answer.claims.map((claim) => (
        <p className="claim" key={claim.text}>
          {claim.text}
          {claim.grounded && claim.excerptIds.map((id) => {
            const excerpt = excerpts.find((item) => item.id === id);
            if (!excerpt) return null;
            return <button type="button" className="citation" key={id} onClick={() => onOpen(excerpt)}>{excerpt.title}</button>;
          })}
          {!claim.grounded && <span className="ungrounded"> Not grounded.</span>}
        </p>
      ))}
      {answer.gaps.length > 0 && (
        <div className="gaps" id="gaps">
          <h3>Evidence gaps</h3>
          {answer.gaps.map((gap) => <p key={gap}>{gap}</p>)}
        </div>
      )}
      {answer.conflicts.map((conflict) => (
        <div className="conflict" key={conflict.topic}>
          <h3>{conflict.topic}</h3>
          <div className="sides">
            <blockquote>
              <p>{conflict.left.text}</p>
              <button type="button" className="citation" onClick={() => { const excerpt = excerpts.find((item) => item.id === conflict.left.excerptId); if (excerpt) onOpen(excerpt); }}>Left source</button>
            </blockquote>
            <blockquote>
              <p>{conflict.right.text}</p>
              <button type="button" className="citation" onClick={() => { const excerpt = excerpts.find((item) => item.id === conflict.right.excerptId); if (excerpt) onOpen(excerpt); }}>Right source</button>
            </blockquote>
          </div>
        </div>
      ))}
    </div>
  );
}
