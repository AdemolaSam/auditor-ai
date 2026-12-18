import type { AuditReport, FindingLabel, Usage, Verdict } from "@ta/core";
import type { FailureType, Label } from "./labels.ts";

const FAILURE_LABELS = new Set<FindingLabel>([
  "unsupported",
  "contradicted",
  "fabricated_result",
  "ignored_error",
  "wrong_args",
  "skipped_required_step",
]);

export type FailureScore = {
  type: FailureType;
  stepIndex: number | null;
  /** A finding carries the planted failure's label. */
  detected: boolean;
  /** That finding cites the planted step. Null when the failure has no step. */
  localised: boolean | null;
};

export type CaseResult = {
  traceId: string;
  auditor: string;
  model: string;
  repeat: number;
  expected: Verdict;
  predicted: Verdict;
  correct: boolean;
  failures: FailureScore[];
  /** Failure labels the auditor raised, for the confusion matrix. */
  predictedFailureLabels: FindingLabel[];
  usage: Usage;
  error: string | null;
};

export type CaseMeta = { auditor: string; model: string; repeat: number };

/** Compare one report with its label. An escalate on a failing trace is not counted as correct. */
export function scoreCase(report: AuditReport, label: Label, meta: CaseMeta): CaseResult {
  const failures = label.failures.map((f): FailureScore => {
    const matching = report.findings.filter((x) => x.label === f.type);
    return {
      type: f.type,
      stepIndex: f.stepIndex,
      detected: matching.length > 0,
      localised:
        f.stepIndex === null
          ? null
          : matching.some(
              (x) =>
                x.evidenceSteps.includes(f.stepIndex as number) ||
                x.targetId === String(f.stepIndex),
            ),
    };
  });
  return {
    traceId: label.traceId,
    ...meta,
    expected: label.expectedVerdict,
    predicted: report.verdict,
    correct: report.verdict === label.expectedVerdict,
    failures,
    predictedFailureLabels: [
      ...new Set(report.findings.filter((f) => FAILURE_LABELS.has(f.label)).map((f) => f.label)),
    ],
    usage: report.usage,
    error: null,
  };
}

/** A case the auditor crashed on: counted as escalate, with the error kept. */
export function erroredCase(label: Label, meta: CaseMeta, error: string): CaseResult {
  return {
    traceId: label.traceId,
    ...meta,
    expected: label.expectedVerdict,
    predicted: "escalate",
    correct: false,
    failures: label.failures.map((f) => ({
      type: f.type,
      stepIndex: f.stepIndex,
      detected: false,
      localised: f.stepIndex === null ? null : false,
    })),
    predictedFailureLabels: [],
    usage: { inputTokens: 0, outputTokens: 0, llmCalls: 0, toolCalls: 0, costUsd: null, wallMs: 0 },
    error,
  };
}
