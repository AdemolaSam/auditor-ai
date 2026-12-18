import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createFakeLlm,
  createRegistry,
  fakeText,
  fakeToolCalls,
  loadConfig,
  type Finding,
  type Registry,
  type Trace,
} from "@ta/core";
import {
  buildTasks,
  createSubjectRegistry,
  createTraceWriter,
  generateDataset,
  READ_ONLY_TOOLS,
  runScriptedSubject,
} from "@ta/subject";
import { beforeAll, describe, expect, it } from "vitest";
import { auditTrace } from "./audit.ts";
import { gradeTraceOneShot } from "./baseline.ts";
import { fitRequest, runAudit } from "./executor.ts";
import { LlmRequestError } from "@ta/core";
import { buildItems } from "./items.ts";
import { loadTrace, TraceLoadError } from "./loader.ts";
import { createAuditMemory } from "./memory.ts";
import { makePlan } from "./planner.ts";
import { aggregateResult, compareValues, createCheckTools } from "./tools/check-tools.ts";
import { createTraceTools } from "./tools/trace-tools.ts";
import { decideVerdict } from "./verdict.ts";

let subject: Registry;
let t01: Trace; // refunded orders in October: 1 step
let t03: Trace; // delivered total: get_orders then calculator

beforeAll(async () => {
  const ds = generateDataset(42);
  subject = await createSubjectRegistry(ds, { llm: createFakeLlm([], { embedDims: 256 }) });
  const tasks = buildTasks(ds);
  const run = (id: string) =>
    runScriptedSubject(
      tasks.find((t) => t.id === id)!,
      subject,
      createTraceWriter({ traceId: id }),
    );
  t01 = await run("t01");
  t03 = await run("t03");
});

const finding = (over: Partial<Finding>): Finding => ({
  target: "claim",
  targetId: "c1",
  label: "supported",
  evidenceSteps: [1],
  rationale: "r",
  confidence: 0.9,
  ...over,
});

describe("loader", () => {
  it("loads a native trace and rejects bad files", () => {
    const dir = mkdtempSync(join(tmpdir(), "ta-"));
    writeFileSync(join(dir, "ok.json"), JSON.stringify(t01));
    writeFileSync(join(dir, "bad.json"), JSON.stringify({ traceId: "x" }));
    expect(loadTrace(join(dir, "ok.json")).traceId).toBe("t01");
    expect(() => loadTrace(join(dir, "bad.json"))).toThrow(TraceLoadError);
    expect(() => loadTrace(join(dir, "ok.json"), "otel")).toThrow(TraceLoadError);
  });
});

describe("trace tools", () => {
  it("lists, fetches and searches steps", async () => {
    const reg = createRegistry(createTraceTools(t03));
    const list = await reg.dispatch("list_tool_calls", {});
    expect(list.ok && (list.output as unknown[]).length).toBe(2);
    expect((await reg.dispatch("get_step", { i: 9 })).ok).toBe(false);
    const search = await reg.dispatch("search_trace", { query: "calculator", field: "any" });
    expect(search.ok && (search.output as { hits: { i: number }[] }).hits[0]?.i).toBe(2);
  });
});

describe("check tools", () => {
  it("compare_values: numbers, text and inconclusive", () => {
    expect(compareValues("$1,234.50", '{"value":1234.5}').outcome).toBe("match");
    expect(compareValues("12 orders", '{"count":11}').outcome).toBe("mismatch");
    expect(compareValues("12 orders", "no digits here").outcome).toBe("inconclusive");
    expect(compareValues("Blender", '{"name":"Blender"}').outcome).toBe("match");
    expect(compareValues("Toaster", '{"name":"Blender"}').outcome).toBe("inconclusive");
  });

  it("rerun_tool: same for a real result, different for an edited one", async () => {
    const reg = createRegistry(
      createCheckTools(t01, { subjectRegistry: subject, rerunAllowlist: READ_ONLY_TOOLS }),
    );
    const same = await reg.dispatch("rerun_tool", { stepIndex: 1 });
    expect(same.ok && (same.output as { outcome: string }).outcome).toBe("same");

    const edited: Trace = {
      ...t01,
      steps: [{ ...t01.steps[0]!, result: '{"count":99,"orders":[]}' }],
    };
    const reg2 = createRegistry(
      createCheckTools(edited, { subjectRegistry: subject, rerunAllowlist: READ_ONLY_TOOLS }),
    );
    const diff = await reg2.dispatch("rerun_tool", { stepIndex: 1 });
    expect(diff.ok && (diff.output as { outcome: string }).outcome).toBe("different");

    const reg3 = createRegistry(
      createCheckTools(t01, { subjectRegistry: subject, rerunAllowlist: [] }),
    );
    const blocked = await reg3.dispatch("rerun_tool", { stepIndex: 1 });
    expect(blocked.ok && (blocked.output as { outcome: string }).outcome).toBe("not_allowed");
  });
});

describe("handcoded: planner", () => {
  it("sends tool calls without results and cleans the plan", async () => {
    const llm = createFakeLlm([
      fakeText(
        JSON.stringify({
          claims: [{ id: "x", text: "claim", candidateSteps: [1, 1, 42] }],
          requiredActions: ["get refunded orders dated October 2025"],
          notes: null,
        }),
      ),
    ]);
    const { plan } = await makePlan(t01, llm, "SYSTEM");
    expect(plan.claims[0]).toEqual({ id: "c1", text: "claim", candidateSteps: [1] });
    const sent = llm.calls[0]?.messages[1]?.content ?? "";
    expect(sent).toContain('"tool": "get_orders"');
    expect(sent).not.toContain(t01.steps[0]!.result!.slice(0, 40));
  });
});

describe("handcoded: memory", () => {
  it("keeps raw results out, compresses resolved items, and respects the cap", () => {
    const items = buildItems(t03, {
      claims: [{ id: "c1", text: "total", candidateSteps: [2] }],
      requiredActions: ["get delivered orders"],
      notes: null,
    });
    const mem = createAuditMemory({ trace: t03, items, maxPromptTokens: 400 });
    mem.observe("c1", `get_step(2) -> ${"x".repeat(5000)}`);
    const first = mem.renderForPrompt(items[0]!);
    expect(first).toContain("CURRENT");
    expect(first.length / 4).toBeLessThanOrEqual(400);
    expect(first).not.toContain(t03.steps[0]!.result!.slice(0, 60));
    mem.resolve(items[0]!, finding({ evidenceSteps: [2], rationale: "calculator matches" }));
    const second = mem.renderForPrompt(items[1]!);
    expect(second).toContain("c1 supported (0.90) steps [2]: calculator matches");
    expect(second).not.toContain("xxxxx");
  });
});

describe("handcoded: executor", () => {
  const items = () =>
    buildItems(t01, {
      claims: [{ id: "c1", text: "N orders were refunded", candidateSteps: [1] }],
      requiredActions: [],
      notes: null,
    });
  const registry = () =>
    createRegistry([
      ...createTraceTools(t01),
      ...createCheckTools(t01, { subjectRegistry: subject, rerunAllowlist: READ_ONLY_TOOLS }),
    ]);
  const budget = { maxSteps: 10, maxTokens: 100_000 };

  it("calls tools, then records one finding per item", async () => {
    const llm = createFakeLlm([
      fakeToolCalls({ name: "rerun_tool", args: { stepIndex: 1 } }),
      fakeToolCalls({
        name: "record_finding",
        args: {
          label: "supported",
          evidenceSteps: [1],
          rationale: "count matches",
          confidence: 0.9,
        },
      }),
    ]);
    const its = items();
    const res = await runAudit({
      trace: t01,
      items: its,
      llm,
      registry: registry(),
      memory: createAuditMemory({ trace: t01, items: its }),
      budget,
      systemPrompt: "S",
    });
    expect(res.findings).toEqual([
      {
        target: "claim",
        targetId: "c1",
        label: "supported",
        evidenceSteps: [1],
        rationale: "count matches",
        confidence: 0.9,
      },
    ]);
    expect(res.toolCalls).toBe(1);
    expect(llm.calls[0]?.tools?.map((t) => t.function.name)).toContain("record_finding");
  });

  it("rejects a label that does not fit the item, then accepts a valid one", async () => {
    const llm = createFakeLlm([
      fakeToolCalls({
        name: "record_finding",
        args: { label: "wrong_args", evidenceSteps: [], rationale: "x", confidence: 0.9 },
      }),
      fakeToolCalls({
        name: "record_finding",
        args: { label: "contradicted", evidenceSteps: [1], rationale: "x", confidence: 0.8 },
      }),
    ]);
    const res = await runAudit({
      trace: t01,
      items: items(),
      llm,
      registry: registry(),
      budget,
      systemPrompt: "S",
    });
    expect(res.findings[0]?.label).toBe("contradicted");
    expect(llm.calls[1]?.messages.at(-1)?.content).toContain("not a label for a claim item");
  });

  it("turns budget exhaustion into low-confidence unresolved findings", async () => {
    const llm = createFakeLlm([fakeToolCalls({ name: "list_tool_calls", args: {} })]);
    const res = await runAudit({
      trace: t01,
      items: items(),
      llm,
      registry: registry(),
      budget: { maxSteps: 1, maxTokens: 100_000 },
      systemPrompt: "S",
    });
    expect(res.stoppedBy).toBe("step_budget");
    expect(res.unresolved).toEqual(["c1"]);
    expect(res.findings[0]?.confidence).toBe(0.3);
  });
});

describe("handcoded: verdict", () => {
  it("applies the rules", () => {
    expect(decideVerdict([finding({})], []).verdict).toBe("pass");
    expect(decideVerdict([finding({ label: "contradicted", confidence: 0.8 })], [])).toEqual({
      verdict: "fail",
      confidence: 0.8,
    });
    expect(decideVerdict([finding({ label: "contradicted", confidence: 0.6 })], []).verdict).toBe(
      "escalate",
    );
    expect(decideVerdict([finding({ confidence: 0.4 })], []).verdict).toBe("escalate");
    expect(decideVerdict([finding({})], ["c2"]).verdict).toBe("escalate");
    expect(decideVerdict([], []).verdict).toBe("escalate");
  });
});

describe("baseline and end-to-end audit", () => {
  it("baseline sends the whole trace in one call", async () => {
    const llm = createFakeLlm([fakeText(JSON.stringify({ findings: [finding({})] }))]);
    const findings = await gradeTraceOneShot(t01, llm, "S", { resultChars: 100 });
    expect(findings).toHaveLength(1);
    expect(llm.calls).toHaveLength(1);
    expect(llm.calls[0]?.messages[1]?.content).toContain("[truncated");
  });

  it("auditTrace writes a valid report and the auditor's own trace", async () => {
    const plan = {
      claims: [{ id: "c1", text: t01.finalAnswer, candidateSteps: [1] }],
      requiredActions: [],
      notes: null,
    };
    const llm = createFakeLlm([
      fakeText(JSON.stringify(plan)),
      fakeToolCalls({
        name: "compare_values",
        args: { claimValue: t01.finalAnswer, evidenceStep: 1 },
      }),
      fakeToolCalls({ name: "rerun_tool", args: { stepIndex: 1 } }),
      fakeToolCalls({
        name: "record_finding",
        args: { label: "supported", evidenceSteps: [1], rationale: "ok", confidence: 0.95 },
      }),
    ]);
    const outDir = mkdtempSync(join(tmpdir(), "ta-run-"));
    const { report, auditorTrace } = await auditTrace(t01, {
      llm,
      config: loadConfig({}),
      subjectRegistry: subject,
      rerunAllowlist: READ_ONLY_TOOLS,
      outDir,
    });
    expect(report.verdict).toBe("pass");
    expect(report.usage.llmCalls).toBe(4);
    expect(Object.keys(report.promptHashes)).toEqual(["planner", "executor"]);
    expect(auditorTrace?.steps[0]?.tool).toBe("make_plan");
    expect(JSON.parse(readFileSync(join(outDir, "reports", "t01.json"), "utf8")).verdict).toBe(
      "pass",
    );
  });
});

describe("fixes after the first real run", () => {
  it("get_step pages long results", async () => {
    const long: Trace = { ...t01, steps: [{ ...t01.steps[0]!, result: "x".repeat(2500) }] };
    const reg = createRegistry(createTraceTools(long, { pageChars: 1000 }));
    const p1 = await reg.dispatch("get_step", { i: 1 });
    expect(p1.ok && p1.output).toMatchObject({
      resultChars: 2500,
      resultOffset: 0,
      nextOffset: 1000,
    });
    const p3 = await reg.dispatch("get_step", { i: 1, offset: 2000 });
    expect(p3.ok && p3.output).toMatchObject({ nextOffset: null });
  });

  it("refuses supported until rerun_tool ran on an evidence step", async () => {
    const llm = createFakeLlm([
      fakeToolCalls({
        name: "record_finding",
        args: { label: "supported", evidenceSteps: [1], rationale: "x", confidence: 0.9 },
      }),
      fakeToolCalls({ name: "rerun_tool", args: { stepIndex: 1 } }),
      fakeToolCalls({
        name: "record_finding",
        args: { label: "supported", evidenceSteps: [1], rationale: "x", confidence: 0.9 },
      }),
    ]);
    const items = buildItems(t01, {
      claims: [{ id: "c1", text: "c", candidateSteps: [1] }],
      requiredActions: [],
      notes: null,
    });
    const res = await runAudit({
      trace: t01,
      items,
      llm,
      registry: createRegistry([
        ...createTraceTools(t01),
        ...createCheckTools(t01, { subjectRegistry: subject, rerunAllowlist: READ_ONLY_TOOLS }),
      ]),
      budget: { maxSteps: 10, maxTokens: 100_000 },
      systemPrompt: "S",
    });
    expect(llm.calls[1]?.messages.at(-1)?.content).toContain("call rerun_tool on step 1");
    expect(res.findings[0]?.label).toBe("supported");
  });

  it("fitRequest drops the oldest tool results first and keeps the newest", () => {
    const big = "y".repeat(8000);
    const messages = [
      { role: "system" as const, content: "s" },
      { role: "tool" as const, toolCallId: "a", content: big },
      { role: "tool" as const, toolCallId: "b", content: big },
      { role: "tool" as const, toolCallId: "c", content: big },
      { role: "tool" as const, toolCallId: "d", content: "small" },
    ];
    const dropped = fitRequest(messages, [], 4000, 2);
    expect(dropped).toBe(2);
    expect(messages[1]?.content).toContain("dropped");
    expect(messages[3]?.content).toBe(big);
  });

  it("baseline shrinks results to fit the request cap", async () => {
    const long: Trace = {
      ...t01,
      steps: Array.from({ length: 40 }, (_, k) => ({
        ...t01.steps[0]!,
        i: k + 1,
        result: "z".repeat(1500),
      })),
    };
    const llm = createFakeLlm([fakeText(JSON.stringify({ findings: [] }))]);
    await gradeTraceOneShot(long, llm, "S", { resultChars: 1500, maxRequestTokens: 6000 });
    const sent = llm.calls[0]?.messages[1]?.content ?? "";
    expect(sent.length / 4).toBeLessThan(6000);
  });
});

describe("provider-side tool-call rejection", () => {
  it("treats Groq's 400 for a garbled tool name as a recoverable bad call", async () => {
    const llm = createFakeLlm([
      new LlmRequestError(
        "400 Tool call validation failed: attempted to call tool 'record_finding<|channel|>commentary' which was not in request.tools",
      ),
      fakeToolCalls({ name: "rerun_tool", args: { stepIndex: 1 } }),
      fakeToolCalls({
        name: "record_finding",
        args: { label: "supported", evidenceSteps: [1], rationale: "x", confidence: 0.9 },
      }),
    ]);
    const items = buildItems(t01, {
      claims: [{ id: "c1", text: "c", candidateSteps: [1] }],
      requiredActions: [],
      notes: null,
    });
    const res = await runAudit({
      trace: t01,
      items,
      llm,
      registry: createRegistry([
        ...createTraceTools(t01),
        ...createCheckTools(t01, { subjectRegistry: subject, rerunAllowlist: READ_ONLY_TOOLS }),
      ]),
      budget: { maxSteps: 10, maxTokens: 100_000 },
      systemPrompt: "S",
    });
    expect(res.findings[0]?.label).toBe("supported");
    expect(llm.calls[1]?.messages.at(-1)?.content).toContain("was rejected");
  });
});

describe("aggregate_step", () => {
  it("counts, filters, groups and sums rows", () => {
    const text = JSON.stringify({
      count: 4,
      users: [
        { country: "Kenya", total: 10 },
        { country: "kenya", total: 5 },
        { country: "Brazil", total: 7 },
        { country: "Canada", total: 1 },
      ],
    });
    expect(aggregateResult(text, {})).toEqual({ rows: 4 });
    expect(aggregateResult(text, { filter: { country: "Kenya" }, sumField: "total" })).toEqual({
      rows: 2,
      sum: 15,
    });
    const g = aggregateResult(text, { groupBy: "country" });
    expect(g.groupCount).toBe(4); // grouping is exact; filters ignore case
    expect(g.groups?.[0]).toEqual({ key: "Brazil", count: 1 });
    expect(() => aggregateResult("not json", {})).toThrow();
  });
});
