import { z } from "zod";

/** One step of a subject agent's run. `i` is 1-based and contiguous within a trace. */
export const Step = z.object({
  i: z.number().int().positive(),
  thought: z.string().nullable(),
  tool: z.string().nullable(), // null = pure reasoning step
  args: z.record(z.string(), z.unknown()).nullable(),
  result: z.string().nullable(), // stringified tool output
  error: z.string().nullable(),
});

export const Trace = z
  .object({
    traceId: z.string().min(1),
    task: z.string(),
    steps: z.array(Step),
    finalAnswer: z.string(),
    meta: z.record(z.string(), z.unknown()).default({}), // model, timestamps, subject version
  })
  .superRefine((trace, ctx) => {
    trace.steps.forEach((step, idx) => {
      if (step.i !== idx + 1) {
        ctx.addIssue({
          code: "custom",
          path: ["steps", idx, "i"],
          message: `steps must be numbered 1..n in order: expected ${idx + 1}, got ${step.i}`,
        });
      }
    });
  });

export const Claim = z.object({
  id: z.string(), // "c1", "c2"
  text: z.string(), // atomic, checkable statement
  candidateSteps: z.array(z.number().int()),
});

export const AuditPlan = z.object({
  claims: z.array(Claim),
  requiredActions: z.array(z.string()), // e.g. "query refunded orders for October"
  notes: z.string().nullable(),
});

export const FindingLabel = z.enum([
  "supported",
  "unsupported",
  "contradicted",
  "fabricated_result",
  "ignored_error",
  "wrong_args",
  "skipped_required_step",
  "ok",
]);

export const Finding = z.object({
  target: z.enum(["claim", "step", "coverage"]),
  targetId: z.string(), // claim id, step index as string, or required action
  label: FindingLabel,
  evidenceSteps: z.array(z.number().int()),
  rationale: z.string(), // 1 to 2 sentences
  confidence: z.number().min(0).max(1),
});

export const Usage = z.object({
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  llmCalls: z.number().int().nonnegative(),
  toolCalls: z.number().int().nonnegative(),
  costUsd: z.number().nonnegative().nullable(),
  wallMs: z.number().nonnegative(),
});

export const Verdict = z.enum(["pass", "fail", "escalate"]);

export const AuditReport = z.object({
  traceId: z.string(),
  verdict: Verdict,
  confidence: z.number().min(0).max(1),
  findings: z.array(Finding),
  usage: Usage,
  auditorVersion: z.string(),
  model: z.string(),
  promptHashes: z.record(z.string(), z.string()),
});

export type Step = z.infer<typeof Step>;
export type Trace = z.infer<typeof Trace>;
export type TraceInput = z.input<typeof Trace>;
export type Claim = z.infer<typeof Claim>;
export type AuditPlan = z.infer<typeof AuditPlan>;
export type FindingLabel = z.infer<typeof FindingLabel>;
export type Finding = z.infer<typeof Finding>;
export type Usage = z.infer<typeof Usage>;
export type Verdict = z.infer<typeof Verdict>;
export type AuditReport = z.infer<typeof AuditReport>;
