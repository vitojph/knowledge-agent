import type { CostKind, UsageView } from "./types.js";

export type RawUsage = {
  input?: number;
  output?: number;
  totalTokens?: number;
  cost?: {
    total?: number;
    totalFromProvider?: boolean;
  };
};

/** Provider-reported cost stays distinct from a catalog estimate. A missing total is unavailable. */
export function presentUsage(usage: RawUsage | undefined): UsageView {
  const inputTokens = typeof usage?.input === "number" ? usage.input : null;
  const outputTokens = typeof usage?.output === "number" ? usage.output : null;
  const totalTokens = typeof usage?.totalTokens === "number" ? usage.totalTokens : null;
  const total = usage?.cost?.total;
  if (typeof total !== "number" || !Number.isFinite(total)) {
    return { inputTokens, outputTokens, totalTokens, cost: null, costKind: "unavailable" };
  }
  const costKind: CostKind = usage?.cost?.totalFromProvider === true ? "provider-reported" : "estimated";
  return {
    inputTokens,
    outputTokens,
    totalTokens,
    cost: total.toFixed(6),
    costKind,
  };
}

export function costLabel(kind: CostKind): string {
  if (kind === "provider-reported") return "Provider-reported";
  if (kind === "estimated") return "Estimated";
  return "Unavailable";
}
