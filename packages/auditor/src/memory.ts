import { approxTokens, truncateText, type Finding, type Trace } from "@ta/core";
import { describeItem, type AuditItem } from "./items.ts";

export type AuditMemory = {
  /** Note a tool observation made while working on an item. */
  observe(itemId: string, line: string): void;
  /** Close an item: its observations collapse into one summary line. */
  resolve(item: AuditItem, finding: Finding): void;
  /** The whole working context for one item, kept under the token cap. */
  renderForPrompt(current: AuditItem): string;
  summaries(): string[];
};

export type MemoryOptions = {
  trace: Trace;
  items: AuditItem[];
  /** Approximate token cap for renderForPrompt (chars / 4). */
  maxPromptTokens?: number;
};

const oneLine = (s: string, max: number) => truncateText(s.replace(/\s+/g, " "), max).text;

/**
 * Working memory for the executor (week 10, after MemGPT): plan, findings and
 * one-line summaries stay in the prompt; raw steps stay outside and are fetched
 * by index with get_step. Observations live only until their item is resolved.
 */
export function createAuditMemory(opts: MemoryOptions): AuditMemory {
  const cap = opts.maxPromptTokens ?? 3000;
  const observations = new Map<string, string[]>();
  const resolved = new Map<string, string>();
  const summaryLines: string[] = [];

  const index = opts.trace.steps.map(
    (s) =>
      `${s.i}. ${s.tool ?? "(reasoning)"} ${s.args ? oneLine(JSON.stringify(s.args), 90) : ""}${s.error ? " [ERROR]" : ""}`,
  );

  function render(
    current: AuditItem,
    limits: { index: number; summaries: number; obs: number; obsChars: number },
  ) {
    const status = opts.items
      .map(
        (it) => `${it.id}=${it.id === current.id ? "CURRENT" : (resolved.get(it.id) ?? "pending")}`,
      )
      .join(", ");
    const obs = (observations.get(current.id) ?? [])
      .slice(-limits.obs)
      .map((o) => `- ${oneLine(o, limits.obsChars)}`);
    const idx =
      index.length > limits.index
        ? [
            ...index.slice(0, limits.index),
            `... ${index.length - limits.index} more steps (use list_tool_calls)`,
          ]
        : index;
    const sums = summaryLines.slice(-limits.summaries);
    return [
      `Task: ${opts.trace.task}`,
      `Final answer: ${opts.trace.finalAnswer}`,
      `Trace has ${opts.trace.steps.length} steps. Index (results omitted; use get_step):`,
      ...idx,
      "",
      `Items: ${status}`,
      sums.length > 0
        ? `Resolved so far:\n${sums.map((s) => `- ${s}`).join("\n")}`
        : "Resolved so far: none",
      "",
      `Current item: ${describeItem(current)}`,
      obs.length > 0
        ? `Observations for this item:\n${obs.join("\n")}`
        : "Observations for this item: none yet",
    ].join("\n");
  }

  return {
    observe(itemId, line) {
      observations.set(itemId, [...(observations.get(itemId) ?? []), line]);
    },
    resolve(item, finding) {
      resolved.set(item.id, `${finding.label} ${finding.confidence.toFixed(2)}`);
      summaryLines.push(
        `${item.id} ${finding.label} (${finding.confidence.toFixed(2)}) steps [${finding.evidenceSteps.join(", ")}]: ${oneLine(finding.rationale, 140)}`,
      );
      observations.delete(item.id);
    },
    renderForPrompt(current) {
      // Shrink in stages until the render fits the cap.
      const stages = [
        { index: 60, summaries: 50, obs: 8, obsChars: 600 },
        { index: 40, summaries: 20, obs: 5, obsChars: 400 },
        { index: 25, summaries: 10, obs: 3, obsChars: 250 },
        { index: 10, summaries: 5, obs: 2, obsChars: 150 },
      ];
      let text = "";
      for (const stage of stages) {
        text = render(current, stage);
        if (approxTokens(text) <= cap) return text;
      }
      return truncateText(text, cap * 4).text;
    },
    summaries: () => [...summaryLines],
  };
}
