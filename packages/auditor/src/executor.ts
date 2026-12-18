import { z } from "zod";
import {
  diffUsage,
  isToolCallRejection,
  FindingLabel,
  type Finding,
  type LlmClient,
  type Message,
  type Registry,
  type Step,
  type ToolDefinition,
  type Trace,
} from "@ta/core";
import { ALLOWED_LABELS, describeItem, type AuditItem } from "./items.ts";
import type { AuditMemory } from "./memory.ts";

export const RecordFindingArgs = z.object({
  label: FindingLabel,
  evidenceSteps: z.array(z.number().int()),
  rationale: z.string().min(1),
  confidence: z.number().min(0).max(1),
});

const RECORD_FINDING: ToolDefinition = {
  type: "function",
  function: {
    name: "record_finding",
    description: "Record your verdict for the CURRENT item. Ends the item.",
    parameters: (() => {
      const { $schema: _s, ...schema } = z.toJSONSchema(RecordFindingArgs) as Record<
        string,
        unknown
      >;
      return schema;
    })(),
  },
};

export type Budget = {
  /** Maximum LLM calls for the whole audit. */
  maxSteps: number;
  /** Maximum input + output tokens for the whole audit. */
  maxTokens: number;
  /** Maximum LLM calls for one item before it is left unresolved. */
  maxCallsPerItem?: number;
  /** Cut tool results shown to the model to this many characters. */
  toolResultChars?: number;
  /**
   * Approximate token cap for one request. Older tool results are dropped to fit
   * (Groq's free tier rejects requests over 8,000 tokens).
   */
  maxRequestTokens?: number;
  /** A claim can be "supported" only after rerun_tool on one of its evidence steps. Default true. */
  requireRerun?: boolean;
};

export type RunAuditOptions = {
  trace: Trace;
  items: AuditItem[];
  llm: LlmClient;
  /** Auditor tools (trace tools + check tools). record_finding is added here. */
  registry: Registry;
  /** With memory: fresh context per item. Without: one growing conversation (week 9). */
  memory?: AuditMemory | null;
  budget: Budget;
  systemPrompt: string;
  model?: string;
};

export type RunAuditResult = {
  findings: Finding[];
  unresolved: string[];
  llmCalls: number;
  toolCalls: number;
  stoppedBy: "done" | "step_budget" | "token_budget";
  /** The auditor's own run, in trace-step form, for debugging. */
  steps: Omit<Step, "i">[];
};

/** Low-confidence finding for an item the budget cut off; pushes the verdict to escalate. */
export function unresolvedFinding(item: AuditItem, why: string): Finding {
  return {
    target: item.kind,
    targetId: item.id,
    label: item.kind === "claim" ? "unsupported" : "ok",
    evidenceSteps: [],
    rationale: `Not resolved: ${why}.`,
    confidence: 0.3,
  };
}

const DROPPED =
  "[result dropped to fit the request size limit; call the tool again if you need it]";

/**
 * Keep a request under `cap` tokens by dropping the oldest tool results, keeping the
 * newest `keep`. Message structure stays valid: each tool reply keeps its slot.
 */
export function fitRequest(
  messages: Message[],
  tools: ToolDefinition[],
  cap: number,
  keep = 2,
): number {
  // JSON and digits tokenise densely, so count 3 characters per token, not 4.
  const size = () =>
    Math.ceil((JSON.stringify(messages).length + JSON.stringify(tools).length) / 3);
  const toolIdx = messages.flatMap((m, i) => (m.role === "tool" ? [i] : []));
  let dropped = 0;
  for (const i of toolIdx.slice(0, Math.max(0, toolIdx.length - keep))) {
    if (size() <= cap) break;
    const m = messages[i];
    if (m && m.role === "tool" && m.content !== DROPPED) {
      messages[i] = { ...m, content: DROPPED };
      dropped += 1;
    }
  }
  return dropped;
}

function initialContext(trace: Trace, items: AuditItem[]): string {
  return [
    `Task: ${trace.task}`,
    `Final answer: ${trace.finalAnswer}`,
    `Trace has ${trace.steps.length} steps (use list_tool_calls and get_step to read them).`,
    `Items to audit: ${items.map((i) => i.id).join(", ")}`,
  ].join("\n");
}

/**
 * ReAct loop over the plan items: think, call a tool, observe, and end each item
 * with record_finding. Stops at the step or token budget; anything left becomes
 * a low-confidence finding.
 */
export async function runAudit(opts: RunAuditOptions): Promise<RunAuditResult> {
  const { trace, items, llm, registry, memory, budget } = opts;
  const tools = [...registry.toOpenAiTools(), RECORD_FINDING];
  const perItem = budget.maxCallsPerItem ?? 8;
  const startUsage = llm.usage();
  const findings: Finding[] = [];
  const unresolved: string[] = [];
  const steps: Omit<Step, "i">[] = [];
  let llmCalls = 0;
  let toolCalls = 0;
  let stoppedBy: RunAuditResult["stoppedBy"] = "done";

  const tokensUsed = () => {
    const u = diffUsage(llm.usage(), startUsage);
    return u.inputTokens + u.outputTokens;
  };

  // Without memory, one conversation carries every observation (week 9 baseline arm).
  const shared: Message[] = [
    { role: "system", content: opts.systemPrompt },
    { role: "user", content: initialContext(trace, items) },
  ];

  for (const item of items) {
    if (stoppedBy !== "done") {
      unresolved.push(item.id);
      findings.push(unresolvedFinding(item, "audit budget exhausted"));
      continue;
    }
    const messages: Message[] = memory
      ? [
          { role: "system", content: opts.systemPrompt },
          { role: "user", content: memory.renderForPrompt(item) },
        ]
      : shared;
    if (!memory) messages.push({ role: "user", content: `Next item. ${describeItem(item)}` });

    let finding: Finding | null = null;
    const rerunSteps = new Set<number>();
    for (let call = 0; call < perItem && finding === null; call += 1) {
      if (llmCalls >= budget.maxSteps) {
        stoppedBy = "step_budget";
        break;
      }
      if (tokensUsed() >= budget.maxTokens) {
        stoppedBy = "token_budget";
        break;
      }
      fitRequest(messages, tools, budget.maxRequestTokens ?? 6000);
      let res;
      try {
        res = await llm.chatWithTools({
          messages,
          tools,
          temperature: 0,
          // Providers count the reply allowance against the request limit.
          maxTokens: 1500,
          ...(opts.model ? { model: opts.model } : {}),
        });
      } catch (err) {
        if (!isToolCallRejection(err)) throw err;
        llmCalls += 1;
        const why = (err as Error).message.replace(/^.*?tool call validation failed:\s*/i, "");
        steps.push({
          thought: null,
          tool: null,
          args: null,
          result: null,
          error: `provider rejected the tool call: ${why}`,
        });
        messages.push({
          role: "user",
          content: `Your last tool call was rejected: ${why}. Call one of these tools by its exact name: ${tools.map((t) => t.function.name).join(", ")}.`,
        });
        continue;
      }
      llmCalls += 1;

      if (res.toolCalls.length === 0) {
        messages.push(
          { role: "assistant", content: res.content },
          {
            role: "user",
            content: `Call record_finding for item ${item.id} now, or call a tool to check something first.`,
          },
        );
        continue;
      }

      messages.push({ role: "assistant", content: res.content, toolCalls: res.toolCalls });
      for (const tc of res.toolCalls) {
        if (tc.name === "record_finding") {
          let reply: string;
          const parsed = (() => {
            try {
              return RecordFindingArgs.safeParse(JSON.parse(tc.argumentsJson));
            } catch {
              return null;
            }
          })();
          if (!parsed || !parsed.success) {
            reply = `ERROR: record_finding needs {label, evidenceSteps, rationale, confidence}. ${parsed && !parsed.success ? z.prettifyError(parsed.error) : "Arguments were not valid JSON."}`;
          } else if (!ALLOWED_LABELS[item.kind].includes(parsed.data.label)) {
            reply = `ERROR: ${parsed.data.label} is not a label for a ${item.kind} item. Use one of: ${ALLOWED_LABELS[item.kind].join(", ")}.`;
          } else if (finding !== null) {
            reply = "Ignored: this item already has a finding.";
          } else if (
            (budget.requireRerun ?? true) &&
            item.kind === "claim" &&
            parsed.data.label === "supported" &&
            parsed.data.evidenceSteps.some((i) => trace.steps[i - 1]?.tool) &&
            !parsed.data.evidenceSteps.some((i) => rerunSteps.has(i))
          ) {
            const toolSteps = parsed.data.evidenceSteps.filter((i) => trace.steps[i - 1]?.tool);
            reply = `ERROR: before marking this claim supported, call rerun_tool on step ${toolSteps.join(" or ")} to rule out a fabricated result.`;
          } else {
            finding = { target: item.kind, targetId: item.id, ...parsed.data };
            reply = "Recorded.";
          }
          steps.push({
            thought: res.content,
            tool: "record_finding",
            args: { item: item.id, raw: tc.argumentsJson },
            result: reply,
            error: null,
          });
          messages.push({ role: "tool", toolCallId: tc.id, content: reply });
          continue;
        }
        toolCalls += 1;
        const out = await registry.dispatch(tc.name, tc.argumentsJson, {
          maxChars: budget.toolResultChars ?? 1500,
        });
        const text = out.ok ? out.text : `ERROR: ${out.error}`;
        if (out.ok && tc.name === "rerun_tool" && typeof out.args.stepIndex === "number") {
          rerunSteps.add(out.args.stepIndex);
        }
        steps.push({
          thought: res.content,
          tool: tc.name,
          args: out.args ?? { _raw: tc.argumentsJson },
          result: out.ok ? out.text : null,
          error: out.ok ? null : out.error,
        });
        messages.push({ role: "tool", toolCallId: tc.id, content: text });
        memory?.observe(item.id, `${tc.name}(${tc.argumentsJson}) -> ${text}`);
      }
    }

    if (finding === null) {
      unresolved.push(item.id);
      finding = unresolvedFinding(
        item,
        stoppedBy === "done" ? "no finding within the per-item limit" : "audit budget exhausted",
      );
    }
    findings.push(finding);
    memory?.resolve(item, finding);
  }

  return { findings, unresolved, llmCalls, toolCalls, stoppedBy, steps };
}
