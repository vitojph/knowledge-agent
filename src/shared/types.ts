export const DEFAULT_TOOL_CAP = 12;
export const MIN_TOOL_CAP = 1;
export const MAX_TOOL_CAP = 24;

export type SourceKind = "web" | "file" | "paste";

export type SourceRecord = {
  id: string;
  kind: SourceKind;
  title: string;
  /** Web URL, knowledge-folder relative path, or "pasted text". */
  locator: string;
  /** Present for paste and for file text kept only in the session log. */
  text?: string;
};

export type ExcerptRecord = {
  id: string;
  sourceId: string;
  title: string;
  kind: SourceKind;
  /** Web URL, or a local heading. */
  locator: string;
  heading: string;
  startLine: number;
  endLine: number;
  text: string;
};

export type ClaimView = {
  text: string;
  grounded: boolean;
  excerptIds: string[];
};

export type ConflictSide = {
  text: string;
  excerptId: string;
};

export type ConflictView = {
  topic: string;
  left: ConflictSide;
  right: ConflictSide;
};

export type PresentedAnswer = {
  claims: ClaimView[];
  gaps: string[];
  conflicts: ConflictView[];
  note: { title: string; tags: string[]; body: string } | null;
  ungrounded: string[];
};

export type CostKind = "provider-reported" | "estimated" | "unavailable";

export type UsageView = {
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  cost: string | null;
  costKind: CostKind;
};

export type TraceView = {
  id: string;
  toolName: string;
  arguments: Record<string, string>;
  outcome: string;
  isError: boolean;
  excerptId?: string;
  blocked?: boolean;
};

export type ChatMessage = {
  id: string;
  role: "user" | "assistant";
  text: string;
  answer?: PresentedAnswer;
  stopped?: boolean;
  limitReached?: boolean;
};

export type SearchHit = {
  title: string;
  url: string;
  snippet: string;
};

export type SessionView = {
  id: string;
  created: string;
  maxToolCalls: number;
  toolCallsUsed: number;
  sources: SourceRecord[];
  excerpts: ExcerptRecord[];
  messages: ChatMessage[];
  traces: TraceView[];
  usage: UsageView[];
  contextNotice: string;
};

export type StatusView = {
  openrouterConfigured: boolean;
  tavilyConfigured: boolean;
  knowledgeDirConfigured: boolean;
  fixtureMode: boolean;
  providerName: string;
  providerNotice: string;
  missing: string[];
  maxToolCalls: number;
};

export type ModelChoice = {
  id: string;
  name: string;
  provider: string;
  toolCapable: true;
};
