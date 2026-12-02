import type { ModelChoice, PresentedAnswer, SearchHit, SessionView, StatusView, UsageView } from "@shared/types";

export type TurnEvent =
  | { event: "status"; data: { text: string } }
  | { event: "tool"; data: { phase: "start" | "end"; toolName: string; outcome: string; isError: boolean; blocked?: boolean; excerptId?: string; arguments: Record<string, string> } }
  | { event: "answer"; data: PresentedAnswer }
  | { event: "usage"; data: UsageView }
  | { event: "limit"; data: { cap: number; used: number } }
  | { event: "stopped"; data: { text: string } }
  | { event: "error"; data: { message: string } }
  | { event: "done"; data: SessionView["messages"][number] };

async function readJson<T>(response: Response): Promise<T> {
  const body = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(body.error || "The workspace could not complete that request.");
  return body;
}

export function getStatus(): Promise<StatusView> {
  return fetch("/api/status").then((response) => readJson<StatusView>(response));
}

export function getModels(): Promise<{ models: ModelChoice[]; providerNotice: string }> {
  return fetch("/api/models").then((response) => readJson(response));
}

export function createSession(): Promise<SessionView> {
  return fetch("/api/sessions", { method: "POST" }).then((response) => readJson(response));
}

export function listSessions(): Promise<{ sessions: { id: string; created: string }[]; contextNotice: string }> {
  return fetch("/api/sessions").then((response) => readJson(response));
}

export function loadSession(id: string): Promise<SessionView> {
  return fetch(`/api/sessions/${id}`).then((response) => readJson(response));
}

export function setToolCap(id: string, maxToolCalls: number): Promise<SessionView> {
  return fetch(`/api/sessions/${id}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ maxToolCalls }),
  }).then((response) => readJson(response));
}

export function addSource(id: string, body: Record<string, unknown>): Promise<{ session: SessionView }> {
  return fetch(`/api/sessions/${id}/sources`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }).then((response) => readJson(response));
}

export function search(id: string, query: string): Promise<{ hits: SearchHit[] }> {
  return fetch(`/api/sessions/${id}/search`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ query }),
  }).then((response) => readJson(response));
}

export function listFiles(): Promise<{ files: { relative: string; title: string }[] }> {
  return fetch("/api/files").then((response) => readJson(response));
}

export function previewNote(id: string, note: { title: string; tags: string[]; body: string }): Promise<{ previewId: string; filename: string; markdown: string; written: false }> {
  return fetch(`/api/sessions/${id}/notes/preview`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(note),
  }).then((response) => readJson(response));
}

export function saveNote(id: string, note: { title: string; tags: string[]; body: string; previewId: string }): Promise<{ filename: string; written: true }> {
  return fetch(`/api/sessions/${id}/notes`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(note),
  }).then((response) => readJson(response));
}

export function stopTurn(id: string): Promise<void> {
  return fetch(`/api/sessions/${id}/stop`, { method: "POST" }).then(() => undefined);
}

export async function ask(id: string, modelId: string, text: string, onEvent: (event: TurnEvent) => void, signal: AbortSignal): Promise<void> {
  const response = await fetch(`/api/sessions/${id}/turns`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ modelId, text }),
    signal,
  });
  if (!response.ok || !response.body) {
    const body = (await response.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error || "The question was not sent.");
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  while (true) {
    const chunk = await reader.read();
    if (chunk.done) break;
    buffer += decoder.decode(chunk.value, { stream: true });
    const frames = buffer.split("\n\n");
    buffer = frames.pop() ?? "";
    for (const frame of frames) {
      const event = frame.match(/^event: (.+)$/m)?.[1] ?? "message";
      const data = frame.match(/^data: (.+)$/m)?.[1];
      if (!data) continue;
      onEvent({ event, data: JSON.parse(data) } as TurnEvent);
    }
  }
}
