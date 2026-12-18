import { AuditPlan, type LlmClient, type Trace } from "@ta/core";

/** Tool calls without their results: what the planner is allowed to see. */
export function compactToolCalls(trace: Trace) {
  return trace.steps.map((s) => ({
    i: s.i,
    tool: s.tool,
    args: s.args,
    hadError: s.error !== null,
  }));
}

export type PlanResult = { plan: AuditPlan; attempts: number };

/**
 * One LLM call: split the final answer into atomic claims, map each to candidate
 * steps, and list the actions the task required. Retries once on invalid JSON.
 */
export async function makePlan(
  trace: Trace,
  llm: LlmClient,
  systemPrompt: string,
  model?: string,
): Promise<PlanResult> {
  const input = {
    task: trace.task,
    finalAnswer: trace.finalAnswer,
    toolCalls: compactToolCalls(trace),
  };
  const { value, attempts } = await llm.chatJson(AuditPlan, {
    messages: [
      { role: "system", content: systemPrompt },
      {
        role: "user",
        content: `Plan the audit. Reply with JSON.\n\n${JSON.stringify(input, null, 1)}`,
      },
    ],
    temperature: 0,
    ...(model ? { model } : {}),
  });
  // Keep only real step numbers and give claims unique ids.
  const n = trace.steps.length;
  const plan: AuditPlan = {
    ...value,
    claims: value.claims.map((c, idx) => ({
      ...c,
      id: `c${idx + 1}`,
      candidateSteps: [...new Set(c.candidateSteps.filter((i) => i >= 1 && i <= n))],
    })),
  };
  return { plan, attempts };
}
