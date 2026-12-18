/**
 * Week 10 (MemGPT, Packer et al., 2023), H2: on 40+ step traces, does paged memory keep
 * recall while using fewer tokens than one growing conversation?
 *
 *   pnpm ta inject --mix long        (once, builds data/cases/long)
 *   pnpm exp:w10 --repeats 3
 */
import { readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createLlmFromConfig, loadConfig, timestampId } from "@ta/core";
import { loadTrace } from "@ta/auditor";
import { readLabels, runEval, type EvalCase, type GroupMetrics } from "@ta/evals";
import { createSubjectRegistry, defaultDataset, READ_ONLY_TOOLS } from "@ta/subject";
import { argList } from "../shared/claims.ts";

const here = dirname(fileURLToPath(import.meta.url));

async function main() {
  const repeats = Number(argList("--repeats", "3")[0]);
  const casesDir = argList("--cases", "data/cases/long")[0] as string;
  const config = loadConfig();
  const labels = readLabels(join(casesDir, "labels"));
  const limit = Number(argList("--limit", "100")[0]);
  const model = argList("--model", config.AUDITOR_MODEL)[0] as string;
  const allCases: EvalCase[] = readdirSync(join(casesDir, "traces"))
    .filter((f) => f.endsWith(".json"))
    .toSorted()
    .flatMap((f) => {
      const trace = loadTrace(join(casesDir, "traces", f));
      const label = labels.get(trace.traceId);
      return label ? [{ trace, label }] : [];
    });
  const cases = allCases.slice(0, limit);
  const subjectRegistry = await createSubjectRegistry(defaultDataset(), {
    llm: createLlmFromConfig(config, "subject"),
  });
  const stamp = timestampId();
  const out: Record<string, GroupMetrics | undefined> = {};
  const arms = [
    { name: "off", auditor: "agent" as const, memory: false },
    { name: "on", auditor: "agent" as const, memory: true },
    { name: "baseline", auditor: "baseline" as const, memory: true },
  ];
  const wanted = argList("--arms", "off,on,baseline");
  for (const arm of arms.filter((a) => wanted.includes(a.name))) {
    const { groups } = await runEval({
      cases,
      auditors: [arm.auditor],
      models: [model],
      repeats,
      memory: arm.memory,
      concurrency: config.EVAL_CONCURRENCY,
      makeLlm: () => createLlmFromConfig(config, "auditor"),
      deps: { config, subjectRegistry, rerunAllowlist: READ_ONLY_TOOLS },
      outDir: join("data", "runs", `${stamp}-w10-${arm.name}`),
      caseSetName: casesDir,
      onResult: (r, done, total) =>
        console.log(
          `[${arm.name} ${done}/${total}] ${r.traceId}: ${r.predicted}${r.error ? ` (${r.error.slice(0, 80)})` : ""}`,
        ),
    });
    out[arm.name] = groups[0];
  }
  const row = (name: string, g?: GroupMetrics) =>
    g
      ? `| ${name} | ${g.verdictAccuracy.hits}/${g.verdictAccuracy.total} | ${g.overallRecall.hits}/${g.overallRecall.total} | ${Math.round(g.cost.meanInputTokens)} | ${Math.round(g.cost.meanOutputTokens)} | ${g.cost.meanLlmCalls.toFixed(1)} | ${g.errors} |`
      : `| ${name} | n/a | n/a | n/a | n/a | n/a | n/a |`;
  const md = [
    "# Week 10: paged memory against one growing conversation (H2)",
    "",
    `Model ${model}. ${cases.length} long cases (40+ steps or long tasks) x ${repeats} repeats. Token budget per audit: ${config.MAX_TOKENS_PER_AUDIT}.`,
    "",
    "| Arm | Verdict accuracy | Recall | Mean tokens in | Mean tokens out | Mean LLM calls | Errors |",
    "| --- | --: | --: | --: | --: | --: | --: |",
    row("off (growing conversation)", out.off),
    row("on (paged memory)", out.on),
    row("baseline (one call, results shrunk to fit)", out.baseline),
    "",
    "H2 holds if recall with memory is within the spread of recall without it, and mean input tokens are lower. The baseline row tests H1 on long traces.",
    "",
  ].join("\n");
  const file = `results-${model.replace(/[^\w.-]+/g, "_")}.md`;
  writeFileSync(join(here, file), md);
  console.log(`Wrote ${join(here, file)}`);
}

main().catch((err: unknown) => {
  console.error(err);
  process.exitCode = 1;
});
