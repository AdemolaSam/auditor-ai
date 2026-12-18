import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  createRegistry,
  diffUsage,
  Trace,
  type AuditReport,
  type Config,
  type LlmClient,
  type Registry,
  type UsageTotals,
} from "@ta/core";
import { gradeTraceOneShot } from "./baseline.ts";
import { runAudit } from "./executor.ts";
import { buildItems } from "./items.ts";
import { createAuditMemory } from "./memory.ts";
import { makePlan } from "./planner.ts";
import { loadPrompt } from "./prompts.ts";
import { createCheckTools } from "./tools/check-tools.ts";
import { createTraceTools } from "./tools/trace-tools.ts";
import { buildReport } from "./verdict.ts";

export const AUDITOR_VERSION = "0.1.0";

export type AuditorKind = "agent" | "baseline";

export type AuditDeps = {
  llm: LlmClient;
  config: Config;
  /** The subject's tools, for rerun_tool. */
  subjectRegistry: Registry;
  rerunAllowlist: readonly string[];
  auditor?: AuditorKind;
  /** Paged memory (week 10). Off = one growing conversation. Default on. */
  memory?: boolean;
  model?: string;
  /** Write reports/<traceId>.json (and the auditor's own trace) under this folder. */
  outDir?: string;
};

export type AuditOutcome = { report: AuditReport; auditorTrace: Trace | null };

function toUsage(u: UsageTotals, toolCalls: number) {
  return {
    inputTokens: u.inputTokens,
    outputTokens: u.outputTokens,
    llmCalls: u.llmCalls,
    toolCalls,
    costUsd: u.costUsd,
    wallMs: Math.round(u.wallMs),
  };
}

/** Audit one trace end to end: plan, execute, verdict, write. */
export async function auditTrace(trace: Trace, deps: AuditDeps): Promise<AuditOutcome> {
  const auditor = deps.auditor ?? "agent";
  const model = deps.model ?? deps.llm.defaultModel;
  const before = deps.llm.usage();
  const started = performance.now();
  let outcome: AuditOutcome;

  if (auditor === "baseline") {
    const prompt = loadPrompt("baseline");
    const findings = await gradeTraceOneShot(trace, deps.llm, prompt.text, {
      resultChars: deps.config.TOOL_RESULT_TRUNCATE_CHARS,
      maxRequestTokens: deps.config.MAX_REQUEST_TOKENS,
      model,
    });
    const used = diffUsage(deps.llm.usage(), before);
    outcome = {
      report: buildReport({
        traceId: trace.traceId,
        findings,
        unresolved: [],
        usage: { ...toUsage(used, 0), wallMs: Math.round(performance.now() - started) },
        model,
        auditorVersion: `${AUDITOR_VERSION}-baseline`,
        promptHashes: { baseline: prompt.hash },
      }),
      auditorTrace: null,
    };
  } else {
    const planner = loadPrompt("planner");
    const executor = loadPrompt("executor");
    const { plan } = await makePlan(trace, deps.llm, planner.text, model);
    const items = buildItems(trace, plan);
    const registry = createRegistry([
      ...createTraceTools(trace),
      ...createCheckTools(trace, {
        subjectRegistry: deps.subjectRegistry,
        rerunAllowlist: deps.rerunAllowlist,
      }),
    ]);
    const memoryOn = deps.memory ?? true;
    const run = await runAudit({
      trace,
      items,
      llm: deps.llm,
      registry,
      memory: memoryOn ? createAuditMemory({ trace, items }) : null,
      budget: {
        maxSteps: deps.config.MAX_EXECUTOR_STEPS,
        maxTokens: deps.config.MAX_TOKENS_PER_AUDIT,
        toolResultChars: deps.config.TOOL_RESULT_TRUNCATE_CHARS,
        maxRequestTokens: deps.config.MAX_REQUEST_TOKENS,
      },
      systemPrompt: executor.text,
      model,
    });
    const used = diffUsage(deps.llm.usage(), before);
    const report = buildReport({
      traceId: trace.traceId,
      findings: run.findings,
      unresolved: run.unresolved,
      usage: { ...toUsage(used, run.toolCalls), wallMs: Math.round(performance.now() - started) },
      model,
      auditorVersion: `${AUDITOR_VERSION}-agent${memoryOn ? "" : "-nomem"}`,
      promptHashes: { planner: planner.hash, executor: executor.hash },
    });
    // Dogfooding: the auditor's own run, as a Trace.
    const auditorTrace = Trace.parse({
      traceId: `audit-${trace.traceId}`,
      task: `Audit trace ${trace.traceId}`,
      steps: [
        {
          thought: "Plan the audit.",
          tool: "make_plan",
          args: { model },
          result: JSON.stringify(plan),
          error: null,
        },
        ...run.steps,
      ].map((s, idx) => ({ ...s, i: idx + 1 })),
      finalAnswer: `${report.verdict} (${report.confidence})`,
      meta: { stoppedBy: run.stoppedBy, unresolved: run.unresolved },
    });
    outcome = { report, auditorTrace };
  }

  if (deps.outDir) {
    mkdirSync(join(deps.outDir, "reports"), { recursive: true });
    writeFileSync(
      join(deps.outDir, "reports", `${trace.traceId}.json`),
      `${JSON.stringify(outcome.report, null, 2)}\n`,
    );
    if (outcome.auditorTrace) {
      mkdirSync(join(deps.outDir, "auditor-traces"), { recursive: true });
      writeFileSync(
        join(deps.outDir, "auditor-traces", `${trace.traceId}.json`),
        `${JSON.stringify(outcome.auditorTrace, null, 2)}\n`,
      );
    }
  }
  return outcome;
}
