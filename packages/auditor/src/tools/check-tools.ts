import { z } from "zod";
import {
  approxEqual,
  defineTool,
  extractNumbers,
  stableStringify,
  truncateText,
  type Registry,
  type Tool,
  type Trace,
} from "@ta/core";

export type CompareOutcome = "match" | "mismatch" | "inconclusive";

export type CompareResult = {
  outcome: CompareOutcome;
  method: "numbers" | "text";
  claimNumbers: number[];
  unmatchedNumbers: number[];
  note: string;
};

const STOP = new Set([
  "the",
  "a",
  "an",
  "of",
  "in",
  "on",
  "and",
  "or",
  "is",
  "was",
  "were",
  "to",
  "for",
  "with",
  "by",
  "it",
  "its",
]);
const words = (s: string) =>
  (s.toLowerCase().match(/[a-z0-9-]+/g) ?? []).filter((w) => !STOP.has(w) && w.length > 1);

/**
 * Deterministic check of a claimed value against evidence text. No LLM inside.
 * Numbers: every number in the claim must appear in the evidence (0.5% tolerance).
 * Text: the claim must appear in the evidence, or all its content words must.
 */
export function compareValues(claimValue: string, evidence: string): CompareResult {
  const claimNumbers = extractNumbers(claimValue);
  if (claimNumbers.length > 0) {
    const evidenceNumbers = extractNumbers(evidence);
    const unmatched = claimNumbers.filter((c) => !evidenceNumbers.some((e) => approxEqual(c, e)));
    if (unmatched.length === 0) {
      return {
        outcome: "match",
        method: "numbers",
        claimNumbers,
        unmatchedNumbers: [],
        note: "every claimed number appears in the evidence",
      };
    }
    return evidenceNumbers.length > 0
      ? {
          outcome: "mismatch",
          method: "numbers",
          claimNumbers,
          unmatchedNumbers: unmatched,
          note: "some claimed numbers do not appear in the evidence",
        }
      : {
          outcome: "inconclusive",
          method: "numbers",
          claimNumbers,
          unmatchedNumbers: unmatched,
          note: "the evidence has no numbers",
        };
  }
  const ev = evidence.toLowerCase().replace(/\s+/g, " ");
  if (ev.includes(claimValue.toLowerCase().replace(/\s+/g, " ").trim())) {
    return {
      outcome: "match",
      method: "text",
      claimNumbers: [],
      unmatchedNumbers: [],
      note: "the claim text appears in the evidence",
    };
  }
  const evWords = new Set(words(evidence));
  const claimWords = words(claimValue);
  if (claimWords.length > 0 && claimWords.every((w) => evWords.has(w))) {
    return {
      outcome: "match",
      method: "text",
      claimNumbers: [],
      unmatchedNumbers: [],
      note: "all content words of the claim appear in the evidence",
    };
  }
  return {
    outcome: "inconclusive",
    method: "text",
    claimNumbers: [],
    unmatchedNumbers: [],
    note: "text not found; judge it yourself",
  };
}

type Row = Record<string, unknown>;

/** The first array of objects in a parsed result, or the one under `path`. */
function rowsOf(value: unknown, path?: string): Row[] {
  if (path && value && typeof value === "object" && !Array.isArray(value)) {
    return rowsOf((value as Row)[path]);
  }
  if (Array.isArray(value))
    return value.filter((v): v is Row => typeof v === "object" && v !== null);
  if (value && typeof value === "object") {
    for (const v of Object.values(value as Row)) {
      if (Array.isArray(v)) return rowsOf(v);
    }
  }
  return [];
}

const same = (a: unknown, b: unknown) =>
  typeof a === "string" && typeof b === "string" ? a.toLowerCase() === b.toLowerCase() : a === b;

export type AggregateArgs = {
  path?: string;
  filter?: Record<string, string | number | boolean>;
  groupBy?: string;
  sumField?: string;
};

/** Deterministic count / group-by / sum over the rows of a JSON tool result. */
export function aggregateResult(resultText: string, a: AggregateArgs) {
  let parsed: unknown;
  try {
    parsed = JSON.parse(resultText);
  } catch {
    throw new Error("the step's result is not JSON");
  }
  const rows = rowsOf(parsed, a.path).filter((r) =>
    Object.entries(a.filter ?? {}).every(([k, v]) => same(r[k], v)),
  );
  const sumOf = (rs: Row[]) =>
    a.sumField === undefined
      ? undefined
      : Math.round(
          rs.reduce(
            (s, r) =>
              s +
              (typeof r[a.sumField as string] === "number"
                ? (r[a.sumField as string] as number)
                : 0),
            0,
          ) * 100,
        ) / 100;
  if (!a.groupBy) return { rows: rows.length, ...(a.sumField ? { sum: sumOf(rows) } : {}) };
  const groups = new Map<string, Row[]>();
  for (const r of rows) {
    const key = String(r[a.groupBy] ?? "(missing)");
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  const out = [...groups.entries()]
    .map(([key, rs]) => ({ key, count: rs.length, ...(a.sumField ? { sum: sumOf(rs) } : {}) }))
    .toSorted(
      (x, y) =>
        (a.sumField ? (y.sum ?? 0) - (x.sum ?? 0) : y.count - x.count) || (x.key < y.key ? -1 : 1),
    );
  return { rows: rows.length, groups: out.slice(0, 15), groupCount: out.length };
}

function normalised(text: string | null): string {
  if (text === null) return "null";
  try {
    return stableStringify(JSON.parse(text));
  } catch {
    return text.trim();
  }
}

export type CheckToolsOptions = {
  /** The subject's tools, for re-running recorded steps. */
  subjectRegistry: Registry;
  /** Only these tools may be re-run (they must be read-only). */
  rerunAllowlist: readonly string[];
};

export function createCheckTools(trace: Trace, opts: CheckToolsOptions): Tool[] {
  const stepResult = (i: number) => {
    const step = trace.steps[i - 1];
    if (!step) throw new Error(`no step ${i}; the trace has ${trace.steps.length} steps`);
    return step.result ?? step.error ?? "";
  };
  return [
    defineTool({
      name: "compare_values",
      description:
        "Deterministically compare a claimed value (e.g. '12 orders', '$431.50', 'Blender') against evidence: pass evidence text, or evidenceStep to use that step's result. Returns match | mismatch | inconclusive.",
      args: z.object({
        claimValue: z.string().min(1),
        evidence: z.string().optional(),
        evidenceStep: z.number().int().min(1).optional(),
      }),
      handler: ({ claimValue, evidence, evidenceStep }) => {
        if (evidence === undefined && evidenceStep === undefined) {
          throw new Error("give evidence text or an evidenceStep");
        }
        const text = evidenceStep !== undefined ? stepResult(evidenceStep) : (evidence ?? "");
        return compareValues(claimValue, text);
      },
    }),
    defineTool({
      name: "aggregate_step",
      description:
        "Count, group and sum the rows of a step's JSON result, deterministically (e.g. orders per product, users per country, total of order totals). Use it for counts, totals and 'most/highest' claims.",
      args: z.object({
        stepIndex: z.number().int().min(1),
        path: z.string().optional(),
        filter: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
        groupBy: z.string().optional(),
        sumField: z.string().optional(),
      }),
      handler: ({ stepIndex, ...rest }) => {
        const step = trace.steps[stepIndex - 1];
        if (!step) throw new Error(`no step ${stepIndex}`);
        if (step.result === null) throw new Error(`step ${stepIndex} has no result`);
        return aggregateResult(step.result, rest);
      },
    }),
    defineTool({
      name: "rerun_tool",
      description:
        "Re-execute the tool call recorded at a step and compare with the recorded result. 'different' means the recorded result was not what the tool returns (possible fabrication).",
      args: z.object({ stepIndex: z.number().int().min(1) }),
      handler: async ({ stepIndex }) => {
        const step = trace.steps[stepIndex - 1];
        if (!step) throw new Error(`no step ${stepIndex}`);
        if (!step.tool) return { outcome: "not_allowed", reason: "this step called no tool" };
        if (!opts.rerunAllowlist.includes(step.tool)) {
          return {
            outcome: "not_allowed",
            reason: `${step.tool} is not on the read-only allowlist`,
          };
        }
        const fresh = await opts.subjectRegistry.dispatch(step.tool, step.args ?? {});
        const freshText = fresh.ok ? fresh.text : `ERROR: ${fresh.error}`;
        const recordedText = step.error !== null ? `ERROR: ${step.error}` : step.result;
        const same = normalised(recordedText) === normalised(freshText);
        return {
          outcome: same ? "same" : "different",
          recorded: truncateText(recordedText ?? "null", 500).text,
          fresh: truncateText(freshText, 500).text,
        };
      },
    }),
  ];
}
