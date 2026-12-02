import type { ExcerptRecord, PresentedAnswer } from "./types.js";

type RawClaim = { text?: unknown; excerptIds?: unknown };
type RawSide = { text?: unknown; excerptId?: unknown };
type RawConflict = { topic?: unknown; left?: RawSide; right?: RawSide };
type RawNote = { title?: unknown; tags?: unknown; body?: unknown };
type RawAnswer = {
  claims?: unknown;
  gaps?: unknown;
  conflicts?: unknown;
  note?: unknown;
};

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function parseAnswer(raw: string): RawAnswer | null {
  const fenced = raw.match(/```(?:research-answer|json)?\s*([\s\S]*?)```/);
  const candidate = fenced?.[1] ?? raw;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(candidate.slice(start, end + 1)) as unknown;
    if (!parsed || typeof parsed !== "object") return null;
    return parsed as RawAnswer;
  } catch {
    return null;
  }
}

function knownIds(excerpts: ExcerptRecord[]): Set<string> {
  return new Set(excerpts.map((excerpt) => excerpt.id));
}

/**
 * A citation renders only when every referenced excerpt was inspected.
 * The check is existence, not whether the excerpt proves the claim.
 */
export function presentAnswer(raw: string, excerpts: ExcerptRecord[]): PresentedAnswer {
  const inspected = knownIds(excerpts);
  const parsed = parseAnswer(raw);
  if (!parsed) {
    return {
      claims: [],
      gaps: ["The answer did not cite inspected excerpts."],
      conflicts: [],
      note: null,
      ungrounded: raw.trim() ? [raw.trim()] : [],
    };
  }

  const claims = Array.isArray(parsed.claims)
    ? parsed.claims.flatMap((item) => {
        const claim = item as RawClaim;
        const text = asString(claim.text);
        if (!text) return [];
        const requested = Array.isArray(claim.excerptIds)
          ? claim.excerptIds.filter((id): id is string => typeof id === "string" && id.length > 0)
          : [];
        const grounded = requested.length > 0 && requested.every((id) => inspected.has(id));
        return [{ text, grounded, excerptIds: grounded ? requested : [] }];
      })
    : [];

  const gaps = Array.isArray(parsed.gaps)
    ? parsed.gaps.filter((gap): gap is string => typeof gap === "string" && gap.trim().length > 0).map((gap) => gap.trim())
    : [];

  const conflicts = Array.isArray(parsed.conflicts)
    ? parsed.conflicts.flatMap((item) => {
        const conflict = item as RawConflict;
        const topic = asString(conflict.topic);
        const leftText = asString(conflict.left?.text);
        const rightText = asString(conflict.right?.text);
        const leftId = asString(conflict.left?.excerptId);
        const rightId = asString(conflict.right?.excerptId);
        if (!topic || !leftText || !rightText || !leftId || !rightId) return [];
        if (!inspected.has(leftId) || !inspected.has(rightId)) return [];
        return [{ topic, left: { text: leftText, excerptId: leftId }, right: { text: rightText, excerptId: rightId } }];
      })
    : [];

  const noteRaw = parsed.note as RawNote | undefined;
  const title = asString(noteRaw?.title);
  const body = asString(noteRaw?.body);
  const tags = Array.isArray(noteRaw?.tags)
    ? noteRaw.tags.filter((tag): tag is string => typeof tag === "string" && tag.trim().length > 0).map((tag) => tag.trim())
    : [];
  const note = title && body ? { title, tags, body } : null;

  if (claims.length === 0 && gaps.length === 0 && conflicts.length === 0) {
    gaps.push("The answer did not cite inspected excerpts.");
  }

  return { claims, gaps, conflicts, note, ungrounded: [] };
}

export function citationAllowed(excerptId: string, excerpts: ExcerptRecord[]): boolean {
  return excerpts.some((excerpt) => excerpt.id === excerptId);
}
