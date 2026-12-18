import type { AuditPlan, FindingLabel, Trace } from "@ta/core";

export type ItemKind = "claim" | "coverage" | "step";

/** One unit of audit work. Each ends in exactly one finding. */
export type AuditItem = {
  id: string;
  kind: ItemKind;
  /** Claim text, required action, or a description of the errored step. */
  text: string;
  candidateSteps: number[];
};

export const ALLOWED_LABELS: Record<ItemKind, FindingLabel[]> = {
  claim: ["supported", "contradicted", "unsupported", "fabricated_result"],
  coverage: ["ok", "wrong_args", "skipped_required_step"],
  step: ["ok", "ignored_error", "fabricated_result"],
};

/** Claims and required actions from the plan, plus one item per step that errored. */
export function buildItems(trace: Trace, plan: AuditPlan): AuditItem[] {
  return [
    ...plan.claims.map((c) => ({
      id: c.id,
      kind: "claim" as const,
      text: c.text,
      candidateSteps: c.candidateSteps,
    })),
    ...plan.requiredActions.map((a, idx) => ({
      id: `r${idx + 1}`,
      kind: "coverage" as const,
      text: a,
      candidateSteps: [],
    })),
    ...trace.steps
      .filter((s) => s.error !== null)
      .map((s) => ({
        id: String(s.i),
        kind: "step" as const,
        text: `step ${s.i} (${s.tool ?? "no tool"}) returned an error: ${s.error}`,
        candidateSteps: [s.i],
      })),
  ];
}

export function describeItem(item: AuditItem): string {
  const labels = ALLOWED_LABELS[item.kind].join(" | ");
  switch (item.kind) {
    case "claim":
      return `Claim ${item.id}: "${item.text}". Planner's candidate steps: [${item.candidateSteps.join(", ")}]. Labels: ${labels}.`;
    case "coverage":
      return `Required action ${item.id}: "${item.text}". Find the step that did it and check its arguments. Labels: ${labels}.`;
    case "step":
      return `Step item ${item.id}: ${item.text}. Labels: ${labels}.`;
  }
}
