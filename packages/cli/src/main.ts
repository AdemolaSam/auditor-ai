import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Command } from "commander";
import pc from "picocolors";
import {
  createLlmFromConfig,
  createRng,
  LOCAL_HASH_EMBEDDING,
  loadConfig,
  timestampId,
  type Config,
  type Trace,
} from "@ta/core";
import {
  buildTasks,
  createSubjectRegistry,
  createTraceWriter,
  defaultDataset,
  READ_ONLY_TOOLS,
  runScriptedSubject,
  runSubjectAgent,
  scoreAnswer,
  TOOLSETS,
  writeDataset,
  type ToolsetName,
} from "@ta/subject";
import { auditTrace, loadTrace, type AuditorKind } from "@ta/auditor";
import {
  ACCEPTANCE_MIX,
  buildCaseSet,
  computeMetrics,
  padTrace,
  readLabels,
  runEval,
  STRETCH_MIX,
  writeLabel,
  writeRunReport,
  type CaseMix,
  type CaseResult,
  type EvalCase,
  type RunMeta,
} from "@ta/evals";

const DATA = "data";
const CLEAN_DIR = join(DATA, "traces", "clean");

function setup() {
  const config = loadConfig();
  const subjectLlm = createLlmFromConfig(config, "subject");
  return { config, subjectLlm };
}

function subjectRegistry(config: Config) {
  return createSubjectRegistry(defaultDataset(), {
    llm: createLlmFromConfig(config, "subject"),
    ...(config.EMBEDDING_MODEL === LOCAL_HASH_EMBEDDING
      ? {}
      : { embeddingCachePath: join(DATA, "dataset", "embeddings.json") }),
  });
}

function readTraces(dir: string): Trace[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .toSorted()
    .map((f) => loadTrace(join(dir, f)));
}

const list = (s: string) =>
  s
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);

const program = new Command()
  .name("ta")
  .description("Trace Auditor: subject agent, auditor and evals (weeks 1 to 11)");

program
  .command("dataset")
  .description("Write the seeded dataset and policy docs to data/dataset for inspection")
  .action(() => {
    writeDataset(defaultDataset(), join(DATA, "dataset"));
    console.log(`Wrote ${join(DATA, "dataset")}`);
  });

program
  .command("generate")
  .description("Produce subject traces: scripted reference runs (default) or the LLM agent")
  .option("--task <ids>", "comma-separated task ids (default: all standard tasks)")
  .option("--long", "include the long tasks (t16 to t18)")
  .option("--mode <mode>", "scripted | agent", "scripted")
  .option("--toolset <name>", "agent tools: v0 | v1 | v2", "v2")
  .option("--model <id>", "subject model (agent mode)")
  .option("--out <dir>", "output folder", CLEAN_DIR)
  .action(
    async (o: {
      task?: string;
      long?: boolean;
      mode: string;
      toolset: ToolsetName;
      model?: string;
      out: string;
    }) => {
      const { config, subjectLlm } = setup();
      const registry = await subjectRegistry(config);
      const tasks = buildTasks(defaultDataset()).filter((t) =>
        o.task ? list(o.task).includes(t.id) : o.long || !t.long,
      );
      let correct = 0;
      for (const task of tasks) {
        const writer = createTraceWriter({
          traceId: o.mode === "agent" ? `${task.id}-agent-${o.toolset}` : task.id,
          outDir: o.mode === "agent" && o.out === CLEAN_DIR ? join(DATA, "traces", "agent") : o.out,
          meta: {
            taskId: task.id,
            mode: o.mode,
            toolset: o.toolset,
            model: o.mode === "agent" ? (o.model ?? subjectLlm.defaultModel) : null,
          },
        });
        const trace =
          o.mode === "agent"
            ? (
                await runSubjectAgent({
                  task: task.question,
                  llm: subjectLlm,
                  registry: registry.only([...TOOLSETS[o.toolset]]),
                  writer,
                  ...(o.model ? { model: o.model } : {}),
                })
              ).trace
            : await runScriptedSubject(task, registry, writer);
        const score = scoreAnswer(task, trace.finalAnswer);
        if (score.correct) correct += 1;
        console.log(
          `${score.correct ? pc.green("correct") : pc.red("wrong  ")} ${task.id} ${trace.steps.length} steps  ${pc.dim(writer.path() ?? "")}`,
        );
        if (!score.correct) console.log(pc.dim(`        ${trace.finalAnswer}`));
      }
      console.log(`${correct}/${tasks.length} correct`);
    },
  );

program
  .command("eval:subject")
  .description("Week 8: run the LLM subject agent on the tasks and score its answers")
  .option("--toolset <name>", "v0 | v1 | v2", "v2")
  .option("--model <id>", "subject model")
  .option("--task <ids>", "comma-separated task ids (default: all standard tasks)")
  .action(async (o: { toolset: ToolsetName; model?: string; task?: string }) => {
    const { config, subjectLlm } = setup();
    const registry = (await subjectRegistry(config)).only([...TOOLSETS[o.toolset]]);
    const tasks = buildTasks(defaultDataset()).filter((t) =>
      o.task ? list(o.task).includes(t.id) : !t.long,
    );
    const outDir = join(DATA, "runs", `${timestampId()}-subject`);
    const rows: string[] = [];
    let correct = 0;
    for (const task of tasks) {
      const writer = createTraceWriter({
        traceId: `${task.id}-agent`,
        outDir: join(outDir, "traces"),
        meta: { taskId: task.id },
      });
      const res = await runSubjectAgent({
        task: task.question,
        llm: subjectLlm,
        registry,
        writer,
        ...(o.model ? { model: o.model } : {}),
      });
      const score = scoreAnswer(task, res.trace.finalAnswer);
      if (score.correct) correct += 1;
      const missed = score.parts
        .filter((p) => !p.ok)
        .map((p) => p.label)
        .join(", ");
      rows.push(
        `| ${task.id} | ${score.correct ? "yes" : "no"} | ${res.trace.steps.length} | ${res.stoppedBy} | ${missed || "-"} | ${res.trace.finalAnswer.replace(/\|/g, "/").replace(/\n/g, " ").slice(0, 160)} |`,
      );
      console.log(
        `${score.correct ? pc.green("correct") : pc.red("wrong  ")} ${task.id} (${res.trace.steps.length} steps, ${res.stoppedBy})`,
      );
    }
    const u = subjectLlm.usage();
    const md = [
      `# Subject agent eval (${o.toolset}, ${o.model ?? subjectLlm.defaultModel})`,
      "",
      `Correct: ${correct}/${tasks.length}. LLM calls: ${u.llmCalls}. Tokens: ${u.inputTokens} in, ${u.outputTokens} out.`,
      "",
      "| Task | Correct | Steps | Stopped by | Missed parts | Answer |",
      "| --- | --- | --: | --- | --- | --- |",
      ...rows,
      "",
    ].join("\n");
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, "subject-eval.md"), md);
    console.log(`${correct}/${tasks.length} correct. Wrote ${join(outDir, "subject-eval.md")}`);
  });

program
  .command("audit")
  .description("Audit one trace file")
  .argument("<trace>", "path to a trace JSON file")
  .option("--auditor <kind>", "agent | baseline", "agent")
  .option("--no-memory", "agent without paged memory (one growing conversation)")
  .option("--model <id>", "auditor model")
  .action(async (path: string, o: { auditor: AuditorKind; memory: boolean; model?: string }) => {
    const { config } = setup();
    const trace = loadTrace(path);
    const outDir = join(DATA, "runs", `${timestampId()}-audit`);
    const { report } = await auditTrace(trace, {
      llm: createLlmFromConfig(config, "auditor"),
      config,
      subjectRegistry: await subjectRegistry(config),
      rerunAllowlist: READ_ONLY_TOOLS,
      auditor: o.auditor,
      memory: o.memory,
      ...(o.model ? { model: o.model } : {}),
      outDir,
    });
    const colour =
      report.verdict === "pass" ? pc.green : report.verdict === "fail" ? pc.red : pc.yellow;
    console.log(
      `${colour(report.verdict.toUpperCase())} confidence ${report.confidence}  ${pc.dim(trace.traceId)}`,
    );
    for (const f of report.findings) {
      console.log(
        `  ${f.target} ${f.targetId}: ${f.label} (${f.confidence}) steps [${f.evidenceSteps.join(", ")}] ${pc.dim(f.rationale)}`,
      );
    }
    const u = report.usage;
    console.log(
      pc.dim(
        `  ${u.llmCalls} LLM calls, ${u.toolCalls} tool calls, ${u.inputTokens + u.outputTokens} tokens, ${(u.wallMs / 1000).toFixed(1)}s. Report: ${join(outDir, "reports", `${trace.traceId}.json`)}`,
      ),
    );
  });

program
  .command("inject")
  .description(
    "Build a labelled case set from clean traces: acceptance (15), stretch (45) or long (week 10)",
  )
  .option("--mix <name>", "acceptance | stretch | long", "acceptance")
  .option("--seed <n>", "random seed", "11")
  .option("--clean <dir>", "clean traces", CLEAN_DIR)
  .action(async (o: { mix: string; seed: string; clean: string }) => {
    const { config } = setup();
    const registry = await subjectRegistry(config);
    let clean = readTraces(o.clean).filter((t) => !t.traceId.includes("--"));
    let mix: CaseMix = o.mix === "stretch" ? STRETCH_MIX : ACCEPTANCE_MIX;
    if (o.mix === "long") {
      // Pad standard traces to 40+ steps; the long tasks (20+ steps) join as clean cases.
      const rng = createRng(Number(o.seed));
      const longTasks = clean.filter((t) => ["t16", "t17", "t18"].includes(t.traceId));
      const padded = [];
      for (const t of clean.filter((x) => !longTasks.includes(x)))
        padded.push(await padTrace(t, 40, { rng, registry }));
      clean = [...longTasks, ...padded];
      mix = {
        clean: 3,
        perType: {
          contradicted: 2,
          fabricated_result: 2,
          ignored_error: 1,
          wrong_args: 1,
          unsupported: 1,
        },
      };
    } else {
      clean = clean.filter((t) => !["t16", "t17", "t18"].includes(t.traceId));
    }
    const cases = await buildCaseSet(clean, mix, { seed: Number(o.seed), registry });
    const dir = join(DATA, "cases", o.mix);
    mkdirSync(join(dir, "traces"), { recursive: true });
    for (const c of cases) {
      writeFileSync(
        join(dir, "traces", `${c.trace.traceId}.json`),
        `${JSON.stringify(c.trace, null, 2)}\n`,
      );
      writeLabel(join(dir, "labels"), c.label);
    }
    console.log(
      `Wrote ${cases.length} cases (${cases.filter((c) => c.label.expectedVerdict === "pass").length} clean) to ${dir}`,
    );
  });

program
  .command("eval")
  .description("Run auditors over a case set and write metrics.md")
  .option("--cases <dir>", "case set folder", join(DATA, "cases", "acceptance"))
  .option("--auditor <kinds>", "agent,baseline", "agent,baseline")
  .option("--models <ids>", "comma-separated auditor models (default: AUDITOR_MODEL)")
  .option("--repeats <n>", "repeats per case", "3")
  .option("--no-memory", "agent without paged memory")
  .option("--concurrency <n>", "parallel audits (default: EVAL_CONCURRENCY)")
  .option("--limit <n>", "only the first n cases")
  .action(
    async (o: {
      cases: string;
      auditor: string;
      models?: string;
      repeats: string;
      memory: boolean;
      concurrency?: string;
      limit?: string;
    }) => {
      const { config } = setup();
      const labels = readLabels(join(o.cases, "labels"));
      let cases: EvalCase[] = readTraces(join(o.cases, "traces")).flatMap((trace) => {
        const label = labels.get(trace.traceId);
        return label ? [{ trace, label }] : [];
      });
      if (o.limit) cases = cases.slice(0, Number(o.limit));
      const models = o.models ? list(o.models) : [config.AUDITOR_MODEL];
      const outDir = join(DATA, "runs", timestampId());
      console.log(
        `Running ${cases.length} cases x ${list(o.auditor).join("+")} x ${models.join("+")} x ${o.repeats} repeats -> ${outDir}`,
      );
      const { groups } = await runEval({
        cases,
        auditors: list(o.auditor) as AuditorKind[],
        models,
        repeats: Number(o.repeats),
        memory: o.memory,
        concurrency: Number(o.concurrency ?? config.EVAL_CONCURRENCY),
        makeLlm: () => createLlmFromConfig(config, "auditor"),
        deps: {
          config,
          subjectRegistry: await subjectRegistry(config),
          rerunAllowlist: READ_ONLY_TOOLS,
        },
        outDir,
        caseSetName: o.cases,
        onResult: (r, done, total) =>
          console.log(
            `${pc.dim(`[${done}/${total}]`)} ${r.correct ? pc.green("ok  ") : pc.red("miss")} ${r.auditor} ${r.traceId} r${r.repeat}: expected ${r.expected}, got ${r.predicted}${r.error ? pc.red(` (${r.error.slice(0, 100)})`) : ""}`,
          ),
      });
      for (const g of groups) {
        const pctOf = (r: { rate: number | null }) =>
          r.rate === null ? "n/a" : `${Math.round(r.rate * 100)}%`;
        console.log(
          `${g.auditor} ${g.model}: accuracy ${pctOf(g.verdictAccuracy)}, recall ${pctOf(g.overallRecall)}, false positives ${pctOf(g.falsePositiveRate)}, mean tokens ${Math.round(g.cost.meanInputTokens + g.cost.meanOutputTokens)}`,
        );
      }
      console.log(`Wrote ${join(outDir, "metrics.md")}`);
    },
  );

program
  .command("merge-runs")
  .description("Merge eval runs (e.g. the same case set split across models) into one report")
  .argument("<dirs...>", "run folders containing metrics.json")
  .action((dirs: string[]) => {
    type RunFile = { meta: RunMeta; results: CaseResult[] };
    const runs = dirs.map(
      (d) => JSON.parse(readFileSync(join(d, "metrics.json"), "utf8")) as RunFile,
    );
    const results = runs.flatMap((r) => r.results);
    // Per model, plus every case pooled. Agent and baseline always shared a model per case.
    const pooled = results.map((r) => ({ ...r, model: "all models (paired)" }));
    const groups = [...computeMetrics(results), ...computeMetrics(pooled)];
    const first = runs[0]?.meta;
    const outDir = join(DATA, "runs", `${timestampId()}-merged`);
    writeRunReport(
      outDir,
      {
        startedAt: new Date().toISOString(),
        caseSet: `merged from ${dirs.join(", ")}`,
        repeats: Math.max(...runs.map((r) => r.meta.repeats)),
        memory: first?.memory ?? true,
        promptHashes: first?.promptHashes ?? {},
        auditorVersion: first?.auditorVersion ?? "",
      },
      groups,
      results,
    );
    console.log(`Wrote ${join(outDir, "metrics.md")}`);
  });

program.parseAsync().catch((err: unknown) => {
  console.error(pc.red((err as Error).message));
  process.exitCode = 1;
});
