import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Trace, type Step } from "@ta/core";

export type StepInput = Omit<Step, "i">;

export type TraceWriter = {
  readonly traceId: string;
  start(task: string): void;
  logStep(step: Partial<StepInput>): Step;
  /** Validate, and write `<outDir>/<traceId>.json` when an outDir was given. */
  finish(finalAnswer: string, extraMeta?: Record<string, unknown>): Trace;
  /** Path of the written file, once finish() has run with an outDir. */
  path(): string | null;
};

export class TraceWriterError extends Error {
  readonly code = "TRACE_WRITER_STATE";
}

export function createTraceWriter(opts: {
  traceId: string;
  outDir?: string;
  meta?: Record<string, unknown>;
}): TraceWriter {
  let task: string | null = null;
  const steps: Step[] = [];
  let written: string | null = null;
  const startedAt = new Date().toISOString();

  return {
    traceId: opts.traceId,
    start(t) {
      if (task !== null) throw new TraceWriterError("start() called twice");
      task = t;
    },
    logStep(s) {
      if (task === null) throw new TraceWriterError("logStep() before start()");
      const step: Step = {
        i: steps.length + 1,
        thought: s.thought ?? null,
        tool: s.tool ?? null,
        args: s.args ?? null,
        result: s.result ?? null,
        error: s.error ?? null,
      };
      steps.push(step);
      return step;
    },
    finish(finalAnswer, extraMeta = {}) {
      if (task === null) throw new TraceWriterError("finish() before start()");
      const trace = Trace.parse({
        traceId: opts.traceId,
        task,
        steps,
        finalAnswer,
        meta: { ...opts.meta, ...extraMeta, startedAt, finishedAt: new Date().toISOString() },
      });
      if (opts.outDir) {
        mkdirSync(opts.outDir, { recursive: true });
        written = join(opts.outDir, `${opts.traceId}.json`);
        writeFileSync(written, `${JSON.stringify(trace, null, 2)}\n`);
      }
      return trace;
    },
    path: () => written,
  };
}
