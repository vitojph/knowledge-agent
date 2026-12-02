import { mkdir, readdir, readFile, appendFile } from "node:fs/promises";
import path from "node:path";
import type { ChatMessage, ExcerptRecord, SearchHit, SourceRecord, TraceView, UsageView } from "../shared/types.js";
import { DEFAULT_TOOL_CAP } from "../shared/types.js";

export const CONTEXT_NOTICE = "Session context may include material already shared with the model.";

export type SessionData = {
  id: string;
  created: string;
  maxToolCalls: number;
  sources: SourceRecord[];
  excerpts: ExcerptRecord[];
  messages: ChatMessage[];
  traces: TraceView[];
  usage: UsageView[];
  searchHits: SearchHit[];
};

type LogLine =
  | { type: "meta"; session: Pick<SessionData, "id" | "created" | "maxToolCalls"> }
  | { type: "source"; source: SourceRecord }
  | { type: "excerpt"; excerpt: ExcerptRecord }
  | { type: "message"; message: ChatMessage }
  | { type: "trace"; trace: TraceView }
  | { type: "usage"; usage: UsageView }
  | { type: "cap"; maxToolCalls: number };

function empty(id: string, created: string, maxToolCalls: number): SessionData {
  return { id, created, maxToolCalls, sources: [], excerpts: [], messages: [], traces: [], usage: [], searchHits: [] };
}

export class SessionStore {
  constructor(private readonly root: string) {}

  private dir(): string {
    return path.join(this.root, "_sessions");
  }

  private file(id: string): string {
    if (!/^[a-zA-Z0-9-]{8,80}$/.test(id)) throw new Error("Unknown session.");
    return path.join(this.dir(), `${id}.jsonl`);
  }

  async create(id: string, maxToolCalls = DEFAULT_TOOL_CAP): Promise<SessionData> {
    await mkdir(this.dir(), { recursive: true });
    const session = empty(id, new Date().toISOString(), maxToolCalls);
    await this.append(id, { type: "meta", session: { id, created: session.created, maxToolCalls } });
    return session;
  }

  async append(id: string, line: LogLine): Promise<void> {
    await appendFile(this.file(id), `${JSON.stringify(line)}\n`, "utf8");
  }

  async load(id: string): Promise<SessionData> {
    const raw = await readFile(this.file(id), "utf8");
    let session = empty(id, "", DEFAULT_TOOL_CAP);
    for (const line of raw.split("\n")) {
      if (!line.trim()) continue;
      const event = JSON.parse(line) as LogLine;
      if (event.type === "meta") {
        session = { ...session, ...event.session, sources: [], excerpts: [], messages: [], traces: [], usage: [], searchHits: [] };
      } else if (event.type === "source") session.sources.push(event.source);
      else if (event.type === "excerpt") session.excerpts.push(event.excerpt);
      else if (event.type === "message") session.messages.push(event.message);
      else if (event.type === "trace") session.traces.push(event.trace);
      else if (event.type === "usage") session.usage.push(event.usage);
      else if (event.type === "cap") session.maxToolCalls = event.maxToolCalls;
    }
    return session;
  }

  async list(): Promise<{ id: string; created: string }[]> {
    let names: string[];
    try {
      names = await readdir(this.dir());
    } catch {
      return [];
    }
    const sessions: { id: string; created: string }[] = [];
    for (const name of names) {
      if (!name.endsWith(".jsonl")) continue;
      const id = name.slice(0, -6);
      try {
        const session = await this.load(id);
        sessions.push({ id: session.id, created: session.created });
      } catch {
        continue;
      }
    }
    return sessions.sort((a, b) => b.created.localeCompare(a.created));
  }
}
