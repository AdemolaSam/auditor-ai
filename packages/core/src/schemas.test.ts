import { describe, expect, it } from "vitest";
import { AuditPlan, AuditReport, Finding, Trace } from "./schemas.ts";

const step = (i: number, over: Partial<Record<string, unknown>> = {}) => ({
  i,
  thought: "check orders",
  tool: "get_orders",
  args: { status: "refunded" },
  result: "[]",
  error: null,
  ...over,
});

describe("Trace", () => {
  it("parses a valid trace and defaults meta", () => {
    const trace = Trace.parse({
      traceId: "t1",
      task: "How many refunded orders?",
      steps: [step(1), step(2, { tool: null, args: null, result: null })],
      finalAnswer: "0",
    });
    expect(trace.meta).toEqual({});
    expect(trace.steps).toHaveLength(2);
  });

  it("rejects steps that are not numbered 1..n in order", () => {
    const result = Trace.safeParse({
      traceId: "t1",
      task: "x",
      steps: [step(1), step(3)],
      finalAnswer: "y",
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(["steps", 1, "i"]);
  });

  it("rejects a missing traceId", () => {
    expect(Trace.safeParse({ traceId: "", task: "x", steps: [], finalAnswer: "y" }).success).toBe(
      false,
    );
  });
});

describe("Finding and plan", () => {
  it("rejects confidence outside 0..1 and unknown labels", () => {
    const base = {
      target: "claim",
      targetId: "c1",
      label: "supported",
      evidenceSteps: [2],
      rationale: "Step 2 shows it.",
      confidence: 0.9,
    };
    expect(Finding.safeParse(base).success).toBe(true);
    expect(Finding.safeParse({ ...base, confidence: 1.2 }).success).toBe(false);
    expect(Finding.safeParse({ ...base, label: "maybe" }).success).toBe(false);
  });

  it("parses a plan", () => {
    const plan = AuditPlan.parse({
      claims: [{ id: "c1", text: "There were 3 refunds.", candidateSteps: [2] }],
      requiredActions: ["query refunded orders"],
      notes: null,
    });
    expect(plan.claims[0]?.id).toBe("c1");
  });

  it("parses a report", () => {
    const report = AuditReport.parse({
      traceId: "t1",
      verdict: "escalate",
      confidence: 0.4,
      findings: [],
      usage: {
        inputTokens: 10,
        outputTokens: 5,
        llmCalls: 1,
        toolCalls: 0,
        costUsd: null,
        wallMs: 12,
      },
      auditorVersion: "0.1.0",
      model: "fake",
      promptHashes: { planner: "abc" },
    });
    expect(report.verdict).toBe("escalate");
  });
});
