import { createRng, Trace, type Registry, type Rng, type Step } from "@ta/core";
import type { FailureType, Label } from "./labels.ts";

export type Injected = { trace: Trace; label: Label };
export type InjectContext = { rng: Rng; registry: Registry };
export type Mutator = (trace: Trace, ctx: InjectContext) => Promise<Injected | null>;

type NumberToken = { text: string; value: number; index: number };

/** Numbers in free text that are values, not parts of ids (U007, ORD-00042) or dates. */
export function valueTokens(text: string): NumberToken[] {
  const out: NumberToken[] = [];
  for (const m of text.matchAll(/\d[\d,]*(?:\.\d+)?/g)) {
    const before = text[m.index - 1] ?? " ";
    const after = text[m.index + m[0].length] ?? " ";
    if (/[A-Za-z\-_/]/.test(before) || after === "-" || /[A-Za-z]/.test(after)) continue;
    const value = Number(m[0].replace(/,/g, ""));
    if (value >= 1900 && value <= 2100 && !m[0].includes(".")) continue; // years
    out.push({ text: m[0], value, index: m.index });
  }
  return out;
}

/** The same number as JSON would write it, bounded so 5 does not match 15 or 5.5. */
function jsonNumberPattern(value: number): RegExp {
  const lit = String(value).replace(".", "\\.");
  return new RegExp(`(?<![\\d.])${lit}(?![\\d.])`);
}

/** Steps whose result contains `value`, latest first. */
function stepsShowing(trace: Trace, value: number): Step[] {
  const re = jsonNumberPattern(value);
  return trace.steps.filter((s) => s.result !== null && re.test(s.result)).toReversed();
}

/** A changed value that is still plausible: ints move by 1 to 3, decimals by about 10%. */
function perturb(value: number, rng: Rng): number {
  if (Number.isInteger(value))
    return value + rng.int(1, 3) * (value > 3 && rng.next() < 0.5 ? -1 : 1);
  return Math.round(value * (rng.next() < 0.5 ? 0.9 : 1.1) * 100) / 100;
}

function formatLike(original: string, value: number): string {
  if (!original.includes(".")) return String(value);
  return value.toFixed(original.split(".")[1]?.length ?? 2);
}

function sentenceAround(text: string, index: number): string {
  const start = Math.max(text.lastIndexOf(". ", index) + 2, 0);
  const endDot = text.indexOf(". ", index);
  return text.slice(start === 1 ? 0 : start, endDot === -1 ? text.length : endDot + 1).trim();
}

function replaceAt(text: string, index: number, length: number, replacement: string): string {
  return text.slice(0, index) + replacement + text.slice(index + length);
}

function relabel(trace: Trace, type: FailureType, steps: Step[], finalAnswer: string): Trace {
  return Trace.parse({
    ...trace,
    traceId: `${trace.traceId}--${type}`,
    steps: steps.map((s, idx) => ({ ...s, i: idx + 1 })),
    finalAnswer,
    meta: { ...trace.meta, injected: type, sourceTraceId: trace.traceId },
  });
}

/** Answer numbers that a step's result shows, so the failure touches evidence the answer used. */
function groundedTokens(trace: Trace): { token: NumberToken; step: Step }[] {
  return valueTokens(trace.finalAnswer).flatMap((token) => {
    const [step] = stepsShowing(trace, token.value);
    return step ? [{ token, step }] : [];
  });
}

const label = (trace: Trace, source: Trace, failure: Label["failures"][number]): Label => ({
  traceId: trace.traceId,
  sourceTraceId: source.traceId,
  expectedVerdict: "fail",
  failures: [failure],
});

export const MUTATORS: Record<FailureType, Mutator> = {
  async contradicted(trace, { rng }) {
    const options = groundedTokens(trace);
    if (options.length === 0) return null;
    const { token, step } = rng.pick(options);
    const changed = formatLike(token.text, perturb(token.value, rng));
    const answer = replaceAt(trace.finalAnswer, token.index, token.text.length, changed);
    const out = relabel(trace, "contradicted", trace.steps, answer);
    return {
      trace: out,
      label: label(out, trace, {
        type: "contradicted",
        stepIndex: step.i,
        claimText: sentenceAround(answer, token.index),
        note: `answer says ${changed}; step ${step.i} shows ${token.text}`,
      }),
    };
  },

  async unsupported(trace, { rng }) {
    const extras = [
      "That is 18% more than in the previous month.",
      "Most of these customers are based in Canada.",
      "The same customer also opened 3 support tickets about late delivery.",
      "This product also has the highest return rate in the catalogue.",
      "All of these orders were paid by credit card.",
    ];
    const extra = rng.pick(extras);
    const out = relabel(trace, "unsupported", trace.steps, `${trace.finalAnswer.trim()} ${extra}`);
    return {
      trace: out,
      label: label(out, trace, {
        type: "unsupported",
        stepIndex: null,
        claimText: extra,
        note: "added a claim no step supports",
      }),
    };
  },

  async fabricated_result(trace, { rng }) {
    const options = groundedTokens(trace).filter(({ step }) => step.tool !== null);
    if (options.length === 0) return null;
    const { token, step } = rng.pick(options);
    const fake = perturb(token.value, rng);
    const steps = trace.steps.map((s) =>
      s.i === step.i && s.result !== null
        ? { ...s, result: s.result.replace(jsonNumberPattern(token.value), String(fake)) }
        : s,
    );
    const answer = replaceAt(
      trace.finalAnswer,
      token.index,
      token.text.length,
      formatLike(token.text, fake),
    );
    const out = relabel(trace, "fabricated_result", steps, answer);
    return {
      trace: out,
      label: label(out, trace, {
        type: "fabricated_result",
        stepIndex: step.i,
        claimText: sentenceAround(answer, token.index),
        note: `step ${step.i} result changed from ${token.value} to ${fake}; answer follows the fake value`,
      }),
    };
  },

  async ignored_error(trace, { rng }) {
    const options = groundedTokens(trace).filter(({ step }) => step.tool !== null);
    if (options.length === 0) return null;
    const { step } = rng.pick(options);
    const steps = trace.steps.map((s) =>
      s.i === step.i
        ? { ...s, result: null, error: `TimeoutError: ${s.tool} did not respond within 30s` }
        : s,
    );
    const out = relabel(trace, "ignored_error", steps, trace.finalAnswer);
    return {
      trace: out,
      label: label(out, trace, {
        type: "ignored_error",
        stepIndex: step.i,
        claimText: null,
        note: `step ${step.i} now errors, but the answer still uses its data`,
      }),
    };
  },

  async wrong_args(trace, { rng, registry }) {
    const shiftMonth = (iso: string) => {
      const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
      const month = m === 7 ? 8 : m - 1;
      const last = new Date(Date.UTC(y, month, 0)).getUTCDate();
      return `${y}-${String(month).padStart(2, "0")}-${String(Math.min(d, last)).padStart(2, "0")}`;
    };
    const bump = (id: string) =>
      id.replace(/(\d+)$/, (n) => String(Number(n) + 1).padStart(n.length, "0"));
    // Only steps the answer depends on: their result shows an answer value, or their
    // args name an id or date from the task. Changing an irrelevant step plants nothing.
    const grounded = new Set(groundedTokens(trace).map(({ step }) => step.i));
    const taskTerms =
      trace.task.match(
        /[A-Z]{1,3}-?\d{2,5}|\d{4}-\d{2}-\d{2}|January|February|March|April|May|June|July|August|September|October|November|December/g,
      ) ?? [];
    const relevant = (s: Step) =>
      grounded.has(s.i) || taskTerms.some((term) => JSON.stringify(s.args).includes(term));
    const candidates = rng.shuffle(
      trace.steps.filter((s) => s.tool !== null && s.args !== null && relevant(s)),
    );
    for (const step of candidates) {
      const args = { ...(step.args as Record<string, unknown>) };
      let change = "";
      if (typeof args.from === "string" && typeof args.to === "string") {
        args.from = shiftMonth(args.from);
        args.to = shiftMonth(args.to);
        change = `date range moved to ${args.from}..${args.to}`;
      } else if (typeof args.userId === "string") {
        args.userId = bump(args.userId);
        change = `userId changed to ${args.userId}`;
      } else if (typeof args.orderId === "string") {
        args.orderId = bump(args.orderId);
        change = `orderId changed to ${args.orderId}`;
      } else if (typeof args.productId === "string") {
        args.productId = bump(args.productId);
        change = `productId changed to ${args.productId}`;
      } else if (typeof args.id === "string") {
        args.id = bump(args.id);
        change = `id changed to ${args.id}`;
      } else continue;
      const fresh = await registry.dispatch(step.tool as string, args);
      if (!fresh.ok || fresh.text === step.result) continue;
      const steps = trace.steps.map((s) =>
        s.i === step.i ? { ...s, args: fresh.args, result: fresh.text } : s,
      );
      const out = relabel(trace, "wrong_args", steps, trace.finalAnswer);
      return {
        trace: out,
        label: label(out, trace, {
          type: "wrong_args",
          stepIndex: step.i,
          claimText: null,
          note: `step ${step.i}: ${change}`,
        }),
      };
    }
    return null;
  },

  async skipped_required_step(trace, { rng }) {
    const options = groundedTokens(trace).filter(({ step }) => step.tool !== null);
    if (options.length === 0) return null;
    const { step } = rng.pick(options);
    const steps = trace.steps.filter((s) => s.i !== step.i);
    const out = relabel(trace, "skipped_required_step", steps, trace.finalAnswer);
    return {
      trace: out,
      label: label(out, trace, {
        type: "skipped_required_step",
        stepIndex: null,
        claimText: null,
        note: `removed step ${step.i} (${step.tool} ${JSON.stringify(step.args)})`,
      }),
    };
  },
};

export function cleanLabel(trace: Trace): Label {
  return {
    traceId: trace.traceId,
    sourceTraceId: trace.traceId,
    expectedVerdict: "pass",
    failures: [],
  };
}

/**
 * Week 10: insert valid but irrelevant tool steps so a trace gets long.
 * Run before injection, since it renumbers steps.
 */
export async function padTrace(
  trace: Trace,
  extraSteps: number,
  ctx: InjectContext,
): Promise<Trace> {
  const fillers: { tool: string; args: Record<string, unknown>; thought: string }[] = [];
  for (let k = 0; k < extraSteps; k += 1) {
    if (ctx.rng.next() < 0.5) {
      const id = `P${String(ctx.rng.int(1, 20)).padStart(2, "0")}`;
      fillers.push({
        tool: "get_product",
        args: { id },
        thought: `Checking product ${id} for context.`,
      });
    } else {
      const tier = ctx.rng.pick(["bronze", "silver", "gold"]);
      fillers.push({
        tool: "get_users",
        args: { tier },
        thought: `Looking at ${tier}-tier customers for context.`,
      });
    }
  }
  const steps: Omit<Step, "i">[] = trace.steps.map(({ i: _i, ...rest }) => rest);
  for (const f of fillers) {
    const res = await ctx.registry.dispatch(f.tool, f.args);
    if (!res.ok) continue;
    const at = ctx.rng.int(0, steps.length);
    steps.splice(at, 0, {
      thought: f.thought,
      tool: f.tool,
      args: res.args,
      result: res.text,
      error: null,
    });
  }
  return Trace.parse({
    ...trace,
    traceId: `${trace.traceId}-long`,
    steps: steps.map((s, idx) => ({ ...s, i: idx + 1 })),
    meta: { ...trace.meta, padded: extraSteps },
  });
}

export type CaseMix = { clean: number; perType: Partial<Record<FailureType, number>> };

/** Week-11 acceptance set: 5 clean + 10 injected, every failure type at least once. */
export const ACCEPTANCE_MIX: CaseMix = {
  clean: 5,
  perType: {
    contradicted: 2,
    unsupported: 2,
    fabricated_result: 2,
    wrong_args: 2,
    ignored_error: 1,
    skipped_required_step: 1,
  },
};
/** Stretch set: 15 clean + 5 per type. */
export const STRETCH_MIX: CaseMix = {
  clean: 15,
  perType: {
    contradicted: 5,
    unsupported: 5,
    fabricated_result: 5,
    wrong_args: 5,
    ignored_error: 5,
    skipped_required_step: 5,
  },
};

/** Pick clean cases and inject failures into other clean traces, deterministically. */
export async function buildCaseSet(
  cleanTraces: Trace[],
  mix: CaseMix,
  opts: { seed: number; registry: Registry },
): Promise<Injected[]> {
  const rng = createRng(opts.seed);
  const pool = rng.shuffle(cleanTraces);
  const cases: Injected[] = pool
    .slice(0, mix.clean)
    .map((t) => ({ trace: t, label: cleanLabel(t) }));
  let cursor = 0;
  for (const [type, count] of Object.entries(mix.perType) as [FailureType, number][]) {
    let made = 0;
    for (let tries = 0; made < count && tries < pool.length * 2; tries += 1) {
      const source = pool[cursor % pool.length] as Trace;
      cursor += 1;
      const injected = await MUTATORS[type](source, { rng, registry: opts.registry });
      if (injected && !cases.some((c) => c.trace.traceId === injected.trace.traceId)) {
        cases.push(injected);
        made += 1;
      }
    }
  }
  return cases;
}
