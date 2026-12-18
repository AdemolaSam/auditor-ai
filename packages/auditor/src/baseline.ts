import { z } from "zod";
import { approxTokens, Finding, truncateText, type LlmClient, type Trace } from "@ta/core";

export const BaselineReply = z.object({ findings: z.array(Finding) });

/** The whole trace as the baseline sees it, with each result cut like the agent's tools cut them. */
export function renderTraceForBaseline(trace: Trace, resultChars: number): string {
  const steps = trace.steps.map((s) => ({
    ...s,
    result: s.result === null ? null : truncateText(s.result, resultChars).text,
  }));
  return JSON.stringify({ task: trace.task, steps, finalAnswer: trace.finalAnswer }, null, 1);
}

/**
 * Week-11 baseline: one LLM call with the whole trace in the prompt. Its findings go
 * through the same verdict rules as the agent's, so only the process differs.
 */
export async function gradeTraceOneShot(
  trace: Trace,
  llm: LlmClient,
  systemPrompt: string,
  opts: { resultChars: number; model?: string; maxRequestTokens?: number },
): Promise<Finding[]> {
  // Best effort on long traces: cut every result shorter until the request fits.
  const budget =
    (opts.maxRequestTokens ?? Number.POSITIVE_INFINITY) - approxTokens(systemPrompt) - 1500;
  let chars = opts.resultChars;
  while (chars > 50 && approxTokens(renderTraceForBaseline(trace, chars)) > budget)
    chars = Math.floor(chars / 2);
  const { value } = await llm.chatJson(BaselineReply, {
    messages: [
      { role: "system", content: systemPrompt },
      {
        role: "user",
        content: `Audit this run. Reply with JSON.\n\n${renderTraceForBaseline(trace, chars)}`,
      },
    ],
    temperature: 0,
    ...(opts.model ? { model: opts.model } : {}),
  });
  return value.findings;
}
