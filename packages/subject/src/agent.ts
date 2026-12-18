import {
  isToolCallRejection,
  type LlmClient,
  type Message,
  type Registry,
  type Trace,
} from "@ta/core";
import type { TraceWriter } from "./trace-writer.ts";

export const SUBJECT_SYSTEM_PROMPT = `You are a careful operations analyst for an online shop.
Answer the user's question using the tools. Think step by step: before each tool call, say in one short sentence what you need and why.
Call tools as many times as needed; never guess numbers you could look up. Use the calculator for arithmetic.
Dates are YYYY-MM-DD. The data covers orders from 2025-07-01 to 2025-12-31.
When you have the answer, reply without calling a tool. Give a short final answer that states the numbers and names you found.`;

export type StopReason = "answered" | "step_budget" | "error_budget";

export type AgentResult = {
  trace: Trace;
  stoppedBy: StopReason;
  llmCalls: number;
};

export type RunAgentOptions = {
  task: string;
  llm: LlmClient;
  /** Tools the agent may use. v0 = get_orders only, v1 adds calculator, v2 = all. */
  registry: Registry;
  writer: TraceWriter;
  model?: string;
  temperature?: number;
  /** Maximum LLM calls. */
  maxSteps?: number;
  /** Stop after this many tool errors in a row (bad args, unknown tool, failed handler). */
  maxConsecutiveErrors?: number;
  system?: string;
};

/**
 * ReAct loop with native tool calling (week 3, extended in weeks 6 and 9).
 * Every tool call becomes one trace step; a final answer is a reply with no tool call.
 * Bad tool calls are not fatal: the error goes back to the model as the observation.
 */
export async function runSubjectAgent(opts: RunAgentOptions): Promise<AgentResult> {
  const maxSteps = opts.maxSteps ?? 15;
  const maxErrors = opts.maxConsecutiveErrors ?? 3;
  const tools = opts.registry.toOpenAiTools();
  const messages: Message[] = [
    { role: "system", content: opts.system ?? SUBJECT_SYSTEM_PROMPT },
    { role: "user", content: opts.task },
  ];
  opts.writer.start(opts.task);

  let llmCalls = 0;
  let consecutiveErrors = 0;
  let nudged = false;

  while (llmCalls < maxSteps) {
    let res;
    try {
      res = await opts.llm.chatWithTools({
        messages,
        tools,
        ...(opts.model ? { model: opts.model } : {}),
        temperature: opts.temperature ?? 0,
      });
    } catch (err) {
      if (!isToolCallRejection(err)) throw err;
      llmCalls += 1;
      consecutiveErrors += 1;
      opts.writer.logStep({ error: `provider rejected the tool call: ${(err as Error).message}` });
      messages.push({
        role: "user",
        content: `Your last tool call was rejected (${(err as Error).message}). Use one of the listed tools by its exact name.`,
      });
      if (consecutiveErrors >= maxErrors) {
        const trace = opts.writer.finish("Unable to answer: the tools kept failing.", {
          llmCalls,
          stoppedBy: "error_budget",
        });
        return { trace, stoppedBy: "error_budget", llmCalls };
      }
      continue;
    }
    llmCalls += 1;
    const thought = res.content?.trim() || res.reasoning?.trim() || null;

    if (res.toolCalls.length === 0) {
      if (res.content && res.content.trim() !== "") {
        const trace = opts.writer.finish(res.content.trim(), { llmCalls, stoppedBy: "answered" });
        return { trace, stoppedBy: "answered", llmCalls };
      }
      if (nudged) break;
      nudged = true;
      messages.push(
        { role: "assistant", content: res.content },
        { role: "user", content: "Reply with a tool call, or give your final answer as text." },
      );
      continue;
    }

    messages.push({ role: "assistant", content: res.content, toolCalls: res.toolCalls });
    for (const [n, call] of res.toolCalls.entries()) {
      const out = await opts.registry.dispatch(call.name, call.argumentsJson);
      opts.writer.logStep({
        thought: n === 0 ? thought : null,
        tool: call.name,
        args: out.args ?? { _raw: call.argumentsJson },
        result: out.ok ? out.text : null,
        error: out.ok ? null : out.error,
      });
      messages.push({
        role: "tool",
        toolCallId: call.id,
        content: out.ok ? out.text : `ERROR: ${out.error}`,
      });
      consecutiveErrors = out.ok ? 0 : consecutiveErrors + 1;
    }
    if (consecutiveErrors >= maxErrors) {
      const trace = opts.writer.finish("Unable to answer: the tools kept failing.", {
        llmCalls,
        stoppedBy: "error_budget",
      });
      return { trace, stoppedBy: "error_budget", llmCalls };
    }
  }

  const trace = opts.writer.finish("Unable to answer within the step budget.", {
    llmCalls,
    stoppedBy: "step_budget",
  });
  return { trace, stoppedBy: "step_budget", llmCalls };
}
