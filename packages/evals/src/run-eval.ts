import type { LlmClient, Trace } from "@ta/core";
import {
  auditTrace,
  loadPrompt,
  AUDITOR_VERSION,
  type AuditDeps,
  type AuditorKind,
} from "@ta/auditor";
import type { Label } from "./labels.ts";
import { computeMetrics, type GroupMetrics } from "./metrics.ts";
import { writeRunReport, type RunMeta } from "./report.ts";
import { erroredCase, scoreCase, type CaseResult } from "./scorer.ts";

export type EvalCase = { trace: Trace; label: Label };

export type RunEvalOptions = {
  cases: EvalCase[];
  auditors: AuditorKind[];
  models: string[];
  repeats: number;
  memory: boolean;
  concurrency: number;
  /** A fresh client per audit keeps usage accounting per audit correct under concurrency. */
  makeLlm: (model: string) => LlmClient;
  deps: Omit<AuditDeps, "llm" | "auditor" | "model" | "memory" | "outDir">;
  outDir: string;
  caseSetName: string;
  onResult?: (r: CaseResult, done: number, total: number) => void;
};

async function pool<T>(jobs: (() => Promise<T>)[], size: number): Promise<T[]> {
  const out: T[] = [];
  let next = 0;
  const worker = async () => {
    while (next < jobs.length) {
      const idx = next;
      next += 1;
      out[idx] = await (jobs[idx] as () => Promise<T>)();
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, size) }, worker));
  return out;
}

/** Run every auditor x model x repeat x case, score against labels, and write metrics. */
export async function runEval(
  opts: RunEvalOptions,
): Promise<{ results: CaseResult[]; groups: GroupMetrics[] }> {
  const total = opts.cases.length * opts.auditors.length * opts.models.length * opts.repeats;
  let done = 0;
  const jobs: (() => Promise<CaseResult>)[] = [];
  for (const auditor of opts.auditors) {
    for (const model of opts.models) {
      for (let repeat = 1; repeat <= opts.repeats; repeat += 1) {
        for (const c of opts.cases) {
          const name = auditor === "agent" && !opts.memory ? "agent-nomem" : auditor;
          const meta = { auditor: name, model, repeat };
          jobs.push(async () => {
            let result: CaseResult;
            try {
              const { report } = await auditTrace(c.trace, {
                ...opts.deps,
                llm: opts.makeLlm(model),
                auditor,
                model,
                memory: opts.memory,
                outDir: `${opts.outDir}/${name}/${model.replace(/[^\w.-]+/g, "_")}/r${repeat}`,
              });
              result = scoreCase(report, c.label, meta);
            } catch (err) {
              result = erroredCase(c.label, meta, (err as Error).message);
            }
            done += 1;
            opts.onResult?.(result, done, total);
            return result;
          });
        }
      }
    }
  }
  const results = await pool(jobs, opts.concurrency);
  const groups = computeMetrics(results);
  const runMeta: RunMeta = {
    startedAt: new Date().toISOString(),
    caseSet: `${opts.caseSetName} (${opts.cases.length} cases: ${opts.cases.filter((c) => c.label.expectedVerdict === "pass").length} clean, ${opts.cases.filter((c) => c.label.expectedVerdict !== "pass").length} injected)`,
    repeats: opts.repeats,
    memory: opts.memory,
    promptHashes: Object.fromEntries(
      (["planner", "executor", "baseline"] as const).map((p) => [p, loadPrompt(p).hash]),
    ),
    auditorVersion: AUDITOR_VERSION,
  };
  writeRunReport(opts.outDir, runMeta, groups, results);
  return { results, groups };
}
