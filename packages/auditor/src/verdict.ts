import type { AuditReport, Finding, FindingLabel, Usage, Verdict } from "@ta/core";

export const FAILURE_LABELS: ReadonlySet<FindingLabel> = new Set([
  "unsupported",
  "contradicted",
  "fabricated_result",
  "ignored_error",
  "wrong_args",
  "skipped_required_step",
]);

export type VerdictRules = {
  /** A failure finding at or above this confidence fails the trace. */
  failAt: number;
  /** Any finding below this confidence sends the trace to a human. */
  escalateBelow: number;
};

/**
 * Starting rules (week 9), to be tuned on the week-11 results:
 * 1. any failure label with confidence >= failAt -> fail (confidence = the strongest such finding)
 * 2. else any unresolved item, any weaker failure finding, or any finding below escalateBelow -> escalate
 * 3. else pass (confidence = the weakest finding); no findings at all -> escalate
 */
export const DEFAULT_RULES: VerdictRules = { failAt: 0.7, escalateBelow: 0.5 };

export function decideVerdict(
  findings: Finding[],
  unresolved: string[],
  rules: VerdictRules = DEFAULT_RULES,
): { verdict: Verdict; confidence: number } {
  const failures = findings.filter((f) => FAILURE_LABELS.has(f.label));
  const strong = failures.filter((f) => f.confidence >= rules.failAt);
  if (strong.length > 0) {
    return { verdict: "fail", confidence: Math.max(...strong.map((f) => f.confidence)) };
  }
  if (findings.length === 0) return { verdict: "escalate", confidence: 0 };
  const weakest = Math.min(...findings.map((f) => f.confidence));
  if (unresolved.length > 0 || failures.length > 0 || weakest < rules.escalateBelow) {
    return { verdict: "escalate", confidence: weakest };
  }
  return { verdict: "pass", confidence: weakest };
}

export type BuildReportInput = {
  traceId: string;
  findings: Finding[];
  unresolved: string[];
  usage: Usage;
  model: string;
  auditorVersion: string;
  promptHashes: Record<string, string>;
  rules?: VerdictRules;
};

export function buildReport(input: BuildReportInput): AuditReport {
  const { verdict, confidence } = decideVerdict(input.findings, input.unresolved, input.rules);
  return {
    traceId: input.traceId,
    verdict,
    confidence: Number(confidence.toFixed(3)),
    findings: input.findings,
    usage: input.usage,
    auditorVersion: input.auditorVersion,
    model: input.model,
    promptHashes: input.promptHashes,
  };
}
