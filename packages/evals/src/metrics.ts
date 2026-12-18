import { FAILURE_TYPES, type FailureType } from "./labels.ts";
import type { CaseResult } from "./scorer.ts";

export type Ratio = { hits: number; total: number; rate: number | null };
const ratio = (hits: number, total: number): Ratio => ({
  hits,
  total,
  rate: total === 0 ? null : hits / total,
});

export type GroupMetrics = {
  auditor: string;
  model: string;
  cases: number;
  repeats: number;
  verdictAccuracy: Ratio;
  /** Accuracy of each repeat, to show the spread. */
  accuracyByRepeat: number[];
  recallByType: Record<FailureType, Ratio>;
  overallRecall: Ratio;
  localisation: Ratio;
  falsePositiveRate: Ratio;
  escalationClean: Ratio;
  escalationFailing: Ratio;
  errors: number;
  cost: {
    meanInputTokens: number;
    meanOutputTokens: number;
    meanLlmCalls: number;
    meanToolCalls: number;
    meanWallMs: number;
    meanCostUsd: number | null;
  };
  /** Planted type -> labels the auditor raised ("none" when it raised no failure). */
  confusion: Record<string, Record<string, number>>;
};

const mean = (xs: number[]) => (xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length);

export function groupMetrics(results: CaseResult[]): GroupMetrics {
  const first = results[0];
  const repeats = [...new Set(results.map((r) => r.repeat))].toSorted((a, b) => a - b);
  const clean = results.filter((r) => r.expected === "pass");
  const failing = results.filter((r) => r.expected !== "pass");
  const planted = results.flatMap((r) => r.failures);
  const recallByType = Object.fromEntries(
    FAILURE_TYPES.map((t) => {
      const of = planted.filter((f) => f.type === t);
      return [t, ratio(of.filter((f) => f.detected).length, of.length)];
    }),
  ) as Record<FailureType, Ratio>;
  const localisable = planted.filter((f) => f.detected && f.localised !== null);
  const confusion: Record<string, Record<string, number>> = {};
  for (const r of failing) {
    for (const f of r.failures) {
      const row = (confusion[f.type] ??= {});
      const labels = r.predictedFailureLabels.length > 0 ? r.predictedFailureLabels : ["none"];
      for (const l of labels) row[l] = (row[l] ?? 0) + 1;
    }
  }
  const costs = results.map((r) => r.usage.costUsd);
  return {
    auditor: first?.auditor ?? "",
    model: first?.model ?? "",
    cases: new Set(results.map((r) => r.traceId)).size,
    repeats: repeats.length,
    verdictAccuracy: ratio(results.filter((r) => r.correct).length, results.length),
    accuracyByRepeat: repeats.map((k) => {
      const rs = results.filter((r) => r.repeat === k);
      return rs.filter((r) => r.correct).length / Math.max(rs.length, 1);
    }),
    recallByType,
    overallRecall: ratio(planted.filter((f) => f.detected).length, planted.length),
    localisation: ratio(localisable.filter((f) => f.localised).length, localisable.length),
    falsePositiveRate: ratio(clean.filter((r) => r.predicted === "fail").length, clean.length),
    escalationClean: ratio(clean.filter((r) => r.predicted === "escalate").length, clean.length),
    escalationFailing: ratio(
      failing.filter((r) => r.predicted === "escalate").length,
      failing.length,
    ),
    errors: results.filter((r) => r.error !== null).length,
    cost: {
      meanInputTokens: mean(results.map((r) => r.usage.inputTokens)),
      meanOutputTokens: mean(results.map((r) => r.usage.outputTokens)),
      meanLlmCalls: mean(results.map((r) => r.usage.llmCalls)),
      meanToolCalls: mean(results.map((r) => r.usage.toolCalls)),
      meanWallMs: mean(results.map((r) => r.usage.wallMs)),
      meanCostUsd: costs.some((c) => c === null) ? null : mean(costs as number[]),
    },
    confusion,
  };
}

/** One group per auditor + model, in a stable order. */
export function computeMetrics(results: CaseResult[]): GroupMetrics[] {
  const groups = new Map<string, CaseResult[]>();
  for (const r of results) {
    const key = `${r.auditor}\u0000${r.model}`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  return [...groups.keys()].toSorted().map((k) => groupMetrics(groups.get(k) ?? []));
}
