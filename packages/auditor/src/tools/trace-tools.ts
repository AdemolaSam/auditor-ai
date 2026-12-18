import { z } from "zod";
import { defineTool, type Tool, type Trace } from "@ta/core";

const FIELDS = ["thought", "args", "result", "any"] as const;

function fieldText(step: Trace["steps"][number], field: (typeof FIELDS)[number]): string {
  const parts = {
    thought: step.thought ?? "",
    args: step.args ? JSON.stringify(step.args) : "",
    result: `${step.result ?? ""} ${step.error ?? ""}`,
  };
  return field === "any" ? `${step.tool ?? ""} ${Object.values(parts).join(" ")}` : parts[field];
}

function snippet(text: string, at: number, len: number, radius = 60): string {
  const start = Math.max(0, at - radius);
  const end = Math.min(text.length, at + len + radius);
  return `${start > 0 ? "..." : ""}${text.slice(start, end)}${end < text.length ? "..." : ""}`;
}

/** Read-only views of one trace. The full trace never goes into the prompt; these fetch parts. */
export type TraceToolsOptions = {
  /** Characters of a step's result returned per get_step page. Keep below the tool-result cut. */
  pageChars?: number;
};

export function createTraceTools(trace: Trace, opts: TraceToolsOptions = {}): Tool[] {
  const pageChars = opts.pageChars ?? 1000;
  return [
    defineTool({
      name: "list_tool_calls",
      description:
        "Compact index of every step: number, tool, args, result length, and whether it errored.",
      args: z.object({}),
      handler: () =>
        trace.steps.map((s) => ({
          i: s.i,
          tool: s.tool,
          args: s.args,
          resultChars: s.result?.length ?? 0,
          hadError: s.error !== null,
        })),
    }),
    defineTool({
      name: "get_step",
      description:
        "Step i: thought, tool, args, error, and one page of its result. Long results come in pages: pass offset = nextOffset to read on.",
      args: z.object({ i: z.number().int().min(1), offset: z.number().int().min(0).optional() }),
      handler: ({ i, offset }) => {
        const step = trace.steps[i - 1];
        if (!step) throw new Error(`no step ${i}; the trace has ${trace.steps.length} steps`);
        const full = step.result ?? "";
        const start = Math.min(offset ?? 0, full.length);
        const end = Math.min(start + pageChars, full.length);
        return {
          ...step,
          result: step.result === null ? null : full.slice(start, end),
          resultChars: full.length,
          resultOffset: start,
          nextOffset: end < full.length ? end : null,
        };
      },
    }),
    defineTool({
      name: "search_trace",
      description:
        "Find steps whose tool name, thought, args or result contain the query (case-insensitive; thousands separators ignored). Returns step numbers with snippets.",
      args: z.object({
        query: z.string().min(1),
        field: z.enum(FIELDS).optional(),
      }),
      handler: ({ query, field }) => {
        const needles = [...new Set([query.toLowerCase(), query.toLowerCase().replace(/,/g, "")])];
        const hits: { i: number; snippet: string }[] = [];
        for (const step of trace.steps) {
          const text = fieldText(step, field ?? "any");
          const lower = text.toLowerCase();
          for (const needle of needles) {
            const at = lower.indexOf(needle);
            if (at !== -1) {
              hits.push({ i: step.i, snippet: snippet(text, at, needle.length) });
              break;
            }
          }
          if (hits.length >= 10) break;
        }
        return { query, matches: hits.length, hits };
      },
    }),
    defineTool({
      name: "get_final_answer",
      description: "The agent's final answer text.",
      args: z.object({}),
      handler: () => ({ finalAnswer: trace.finalAnswer }),
    }),
  ];
}
