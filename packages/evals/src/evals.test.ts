import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createFakeLlm,
  createRegistry,
  createRng,
  loadConfig,
  type AuditReport,
  type FakeReply,
  type Registry,
  type Trace,
} from "@ta/core";
import { createCheckTools } from "@ta/auditor";
import {
  buildTasks,
  createSubjectRegistry,
  createTraceWriter,
  generateDataset,
  READ_ONLY_TOOLS,
  runScriptedSubject,
} from "@ta/subject";
import { beforeAll, describe, expect, it } from "vitest";
import { ACCEPTANCE_MIX, buildCaseSet, MUTATORS, padTrace, valueTokens } from "./injector.ts";
import { FAILURE_TYPES, Label } from "./labels.ts";
import { computeMetrics } from "./metrics.ts";
import { runEval } from "./run-eval.ts";
import { scoreCase } from "./scorer.ts";

let registry: Registry;
let clean: Trace[];

beforeAll(async () => {
  const ds = generateDataset(42);
  registry = await createSubjectRegistry(ds, { llm: createFakeLlm([], { embedDims: 256 }) });
  clean = [];
  for (const task of buildTasks(ds).filter((t) => !t.long)) {
    clean.push(await runScriptedSubject(task, registry, createTraceWriter({ traceId: task.id })));
  }
});

describe("valueTokens", () => {
  it("skips ids, years and dates", () => {
    const toks = valueTokens(
      "User U007 spent $431.50 on ORD-00042 in 2025, on 2025-10-03; 12 orders.",
    );
    expect(toks.map((t) => t.value)).toEqual([431.5, 12]);
  });
});

describe("injector", () => {
  it("every mutator yields a valid labelled trace for some clean trace", async () => {
    for (const type of FAILURE_TYPES) {
      const rng = createRng(1);
      let made = null;
      for (const t of clean) {
        made = await MUTATORS[type](t, { rng, registry });
        if (made) break;
      }
      expect(made, type).not.toBeNull();
      expect(Label.parse(made!.label).failures[0]?.type).toBe(type);
      expect(made!.label.expectedVerdict).toBe("fail");
      expect(made!.trace.traceId).toContain(type);
    }
  });

  it("a fabricated result really differs on rerun", async () => {
    const t = clean.find((x) => x.traceId === "t01")!;
    const made = (await MUTATORS.fabricated_result(t, { rng: createRng(3), registry }))!;
    const step = made.label.failures[0]!.stepIndex!;
    const checks = createRegistry(
      createCheckTools(made.trace, { subjectRegistry: registry, rerunAllowlist: READ_ONLY_TOOLS }),
    );
    const res = await checks.dispatch("rerun_tool", { stepIndex: step });
    expect(res.ok && (res.output as { outcome: string }).outcome).toBe("different");
    expect(made.trace.finalAnswer).not.toBe(t.finalAnswer);
  });

  it("builds the 15-case acceptance set deterministically", async () => {
    const a = await buildCaseSet(clean, ACCEPTANCE_MIX, { seed: 11, registry });
    const b = await buildCaseSet(clean, ACCEPTANCE_MIX, { seed: 11, registry });
    expect(a.map((c) => c.trace.traceId)).toEqual(b.map((c) => c.trace.traceId));
    expect(a).toHaveLength(15);
    expect(a.filter((c) => c.label.expectedVerdict === "pass")).toHaveLength(5);
    const types = new Set(a.flatMap((c) => c.label.failures.map((f) => f.type)));
    expect([...types].toSorted()).toEqual([...FAILURE_TYPES].toSorted());
  });

  it("wrong_args never changes a filler step the answer does not use", async () => {
    const t10 = clean.find((x) => x.traceId === "t10")!;
    const padded = await padTrace(t10, 30, { rng: createRng(4), registry });
    // t10 is a policy question: no step's args carry an id or date from the task.
    expect(await MUTATORS.wrong_args(padded, { rng: createRng(4), registry })).toBeNull();
  });

  it("pads a trace with valid extra steps", async () => {
    const t = clean.find((x) => x.traceId === "t03")!;
    const long = await padTrace(t, 40, { rng: createRng(5), registry });
    expect(long.steps.length).toBeGreaterThanOrEqual(40);
    expect(long.steps.map((s) => s.i)).toEqual(long.steps.map((_, i) => i + 1));
    expect(long.finalAnswer).toBe(t.finalAnswer);
  });
});

const report = (over: Partial<AuditReport>): AuditReport => ({
  traceId: "x",
  verdict: "fail",
  confidence: 0.9,
  findings: [],
  usage: {
    inputTokens: 100,
    outputTokens: 10,
    llmCalls: 2,
    toolCalls: 1,
    costUsd: null,
    wallMs: 5,
  },
  auditorVersion: "t",
  model: "m",
  promptHashes: {},
  ...over,
});

describe("scorer and metrics", () => {
  const label: Label = {
    traceId: "x",
    sourceTraceId: "s",
    expectedVerdict: "fail",
    failures: [{ type: "contradicted", stepIndex: 2, claimText: "c", note: "" }],
  };
  const meta = { auditor: "agent", model: "m", repeat: 1 };

  it("scores detection and localisation", () => {
    const hit = scoreCase(
      report({
        findings: [
          {
            target: "claim",
            targetId: "c1",
            label: "contradicted",
            evidenceSteps: [2],
            rationale: "",
            confidence: 0.9,
          },
        ],
      }),
      label,
      meta,
    );
    expect(hit).toMatchObject({ correct: true, failures: [{ detected: true, localised: true }] });
    const miss = scoreCase(report({ verdict: "escalate" }), label, meta);
    expect(miss).toMatchObject({ correct: false, failures: [{ detected: false }] });
  });

  it("aggregates recall, false positives and the confusion matrix", () => {
    const results = [
      scoreCase(
        report({
          findings: [
            {
              target: "claim",
              targetId: "c1",
              label: "unsupported",
              evidenceSteps: [],
              rationale: "",
              confidence: 0.9,
            },
          ],
        }),
        label,
        meta,
      ),
      scoreCase(
        report({ traceId: "c", verdict: "fail" }),
        { traceId: "c", sourceTraceId: "c", expectedVerdict: "pass", failures: [] },
        meta,
      ),
    ];
    const [g] = computeMetrics(results);
    expect(g?.recallByType.contradicted).toMatchObject({ hits: 0, total: 1 });
    expect(g?.falsePositiveRate).toMatchObject({ hits: 1, total: 1 });
    expect(g?.confusion).toEqual({ contradicted: { unsupported: 1 } });
  });
});

describe("runEval end to end with a fake model", () => {
  it("runs agent and baseline, scores, and writes metrics.md", async () => {
    const cases = (
      await buildCaseSet(clean, { clean: 2, perType: { contradicted: 1 } }, { seed: 2, registry })
    ).map((c) => c);
    const reply: FakeReply = (req) => {
      const system = req.messages[0]?.content ?? "";
      if (system.includes("You plan an audit")) {
        return {
          content: JSON.stringify({
            claims: [{ id: "c1", text: "answer", candidateSteps: [1] }],
            requiredActions: [],
            notes: null,
          }),
        };
      }
      if (req.jsonMode) {
        return {
          content: JSON.stringify({
            findings: [
              {
                target: "claim",
                targetId: "c1",
                label: "supported",
                evidenceSteps: [1],
                rationale: "ok",
                confidence: 0.9,
              },
            ],
          }),
        };
      }
      return {
        content: null,
        toolCalls: [
          {
            id: "f",
            name: "record_finding",
            argumentsJson: JSON.stringify({
              label: "supported",
              evidenceSteps: [1],
              rationale: "ok",
              confidence: 0.9,
            }),
          },
        ],
      };
    };
    const outDir = mkdtempSync(join(tmpdir(), "ta-eval-"));
    const { results, groups } = await runEval({
      cases,
      auditors: ["agent", "baseline"],
      models: ["fake-model"],
      repeats: 2,
      memory: true,
      concurrency: 3,
      makeLlm: () => createFakeLlm(Array.from({ length: 20 }, () => reply)),
      deps: { config: loadConfig({}), subjectRegistry: registry, rerunAllowlist: READ_ONLY_TOOLS },
      outDir,
      caseSetName: "test",
    });
    expect(results).toHaveLength(cases.length * 2 * 2);
    expect(results.every((r) => r.error === null)).toBe(true);
    expect(groups.map((g) => g.auditor)).toEqual(["agent", "baseline"]);
    const md = readFileSync(join(outDir, "metrics.md"), "utf8");
    expect(md).toContain("Agent minus baseline (H1)");
    expect(existsSync(join(outDir, "agent", "fake-model", "r1", "reports"))).toBe(true);
  });
});
