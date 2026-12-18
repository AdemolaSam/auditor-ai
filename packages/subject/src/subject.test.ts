import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createFakeLlm, fakeRawToolCall, fakeText, fakeToolCalls, type Registry } from "@ta/core";
import { beforeAll, describe, expect, it } from "vitest";
import { runSubjectAgent } from "./agent.ts";
import { generateDataset, type Dataset } from "./dataset.ts";
import { createSubjectMcpServer } from "./mcp-server.ts";
import { buildIndex, chunkDoc, cosine } from "./rag.ts";
import { runScriptedSubject } from "./scripted.ts";
import { buildTasks, scoreAnswer } from "./tasks.ts";
import { calculate, createSubjectRegistry, TOOLSETS } from "./tools.ts";
import { createTraceWriter } from "./trace-writer.ts";

let ds: Dataset;
let registry: Registry;

beforeAll(async () => {
  ds = generateDataset(42);
  registry = await createSubjectRegistry(ds, { llm: createFakeLlm([], { embedDims: 256 }) });
});

describe("dataset", () => {
  it("is deterministic for a seed and has the planned sizes", () => {
    const again = generateDataset(42);
    expect(again).toEqual(ds);
    expect(generateDataset(7).orders).not.toEqual(ds.orders);
    expect([ds.users.length, ds.orders.length, ds.products.length, ds.tickets.length]).toEqual([
      50, 200, 20, 40,
    ]);
    expect(ds.tickets.find((t) => t.id === "T017")?.body).toContain("crack");
  });
});

describe("calculator", () => {
  it("handles precedence, parentheses, decimals and commas", () => {
    expect(calculate("2 + 3 * 4")).toBe(14);
    expect(calculate("(1,000.50 + 99.5) / 2")).toBe(550);
    expect(calculate("-3 + 5")).toBe(2);
  });
  it("rejects anything that is not arithmetic", () => {
    expect(() => calculate("process.exit()")).toThrow();
    expect(() => calculate("1 / 0")).toThrow();
    expect(() => calculate("")).toThrow();
  });
});

describe("handcoded: rag", () => {
  it("chunks by paragraph within the size limit", () => {
    const chunks = chunkDoc(
      { id: "d", source: "s", text: "a".repeat(50) + "\n\n" + "b".repeat(50) },
      { maxChars: 60 },
    );
    expect(chunks.map((c) => c.id)).toEqual(["d#0", "d#1"]);
    expect(cosine([1, 0], [1, 0])).toBe(1);
    expect(cosine([1, 0], [0, 1])).toBe(0);
  });

  it("ranks the relevant document first and caches embeddings", async () => {
    const llm = createFakeLlm([], { embedDims: 256 });
    const index = await buildIndex(
      [
        { id: "refund", source: "p", text: "Refunds are allowed within 30 days of delivery." },
        { id: "ship", source: "p", text: "Standard shipping is free over 75 dollars." },
      ],
      { llm },
    );
    const [top] = await index.search("how many days for a refund", 1);
    expect(top?.docId).toBe("refund");
    expect(llm.embedCalls).toHaveLength(2); // one for the docs, one for the query
  });
});

describe("tools", () => {
  it("filters orders and validates dates", async () => {
    const res = await registry.dispatch("get_orders", {
      status: "refunded",
      from: "2025-10-01",
      to: "2025-10-31",
    });
    expect(res.ok).toBe(true);
    const bad = await registry.dispatch("get_orders", { from: "October" });
    expect(bad).toMatchObject({ ok: false, code: "INVALID_ARGS" });
  });

  it("finds the cracked-blender ticket first", async () => {
    const res = await registry.dispatch("search_tickets", { query: "blender jug arrived cracked" });
    expect(res.ok && (res.output as { hits: { ticketId: string }[] }).hits[0]?.ticketId).toBe(
      "T017",
    );
  });
});

describe("tasks and reference scripts", () => {
  it("has 15 standard and 3 long tasks", () => {
    const tasks = buildTasks(ds);
    expect(tasks.filter((t) => !t.long)).toHaveLength(15);
    expect(tasks.filter((t) => t.long)).toHaveLength(3);
  });

  it("every reference script answers its own task correctly", async () => {
    for (const task of buildTasks(ds)) {
      const trace = await runScriptedSubject(
        task,
        registry,
        createTraceWriter({ traceId: task.id }),
      );
      const score = scoreAnswer(task, trace.finalAnswer);
      expect(score, `${task.id}: ${trace.finalAnswer}`).toMatchObject({ correct: true });
      if (task.long) expect(trace.steps.length, task.id).toBeGreaterThanOrEqual(20);
    }
  });

  it("scores wrong answers as wrong", () => {
    const [t01] = buildTasks(ds);
    expect(scoreAnswer(t01!, "There were 999 refunds.").correct).toBe(false);
  });
});

describe("trace writer", () => {
  it("numbers steps and enforces call order", () => {
    const w = createTraceWriter({ traceId: "x" });
    expect(() => w.logStep({})).toThrow();
    w.start("task");
    w.logStep({ tool: "a" });
    w.logStep({ thought: "b" });
    const trace = w.finish("done");
    expect(trace.steps.map((s) => s.i)).toEqual([1, 2]);
    expect(trace.meta).toHaveProperty("finishedAt");
  });
});

describe("handcoded: subject agent", () => {
  const run = (
    llm: ReturnType<typeof createFakeLlm>,
    toolset: keyof typeof TOOLSETS = "v1",
    maxSteps = 10,
  ) =>
    runSubjectAgent({
      task: "How many orders were refunded in October 2025?",
      llm,
      registry: registry.only([...TOOLSETS[toolset]]),
      writer: createTraceWriter({ traceId: "agent-test" }),
      maxSteps,
    });

  it("v0: calls its single tool, then answers", async () => {
    const llm = createFakeLlm([
      fakeToolCalls({
        name: "get_orders",
        args: { status: "refunded", from: "2025-10-01", to: "2025-10-31" },
      }),
      fakeText("There were 5 refunded orders."),
    ]);
    const res = await run(llm, "v0");
    expect(res.stoppedBy).toBe("answered");
    expect(res.trace.steps).toHaveLength(1);
    expect(res.trace.steps[0]?.tool).toBe("get_orders");
    expect(llm.calls[0]?.tools?.map((t) => t.function.name)).toEqual(["get_orders"]);
    // The tool result goes back to the model as a tool message.
    expect(llm.calls[1]?.messages.at(-1)?.role).toBe("tool");
  });

  it("v1: recovers from malformed JSON, bad args and unknown tools", async () => {
    const llm = createFakeLlm([
      fakeRawToolCall("get_orders", "{status: refunded"),
      fakeToolCalls({ name: "get_orders", args: { from: "Oct" } }),
      fakeToolCalls({ name: "calculator", args: { expression: "2+3" } }),
      fakeToolCalls({ name: "teleport", args: {} }),
      fakeText("5"),
    ]);
    const res = await run(llm);
    expect(res.stoppedBy).toBe("answered");
    expect(res.trace.steps.map((s) => s.error === null)).toEqual([false, false, true, false]);
    expect(res.trace.steps[0]?.args).toEqual({ _raw: "{status: refunded" });
    const errorObservation = llm.calls[1]?.messages.at(-1);
    expect(errorObservation?.content).toMatch(/^ERROR: arguments are not valid JSON/);
  });

  it("stops after three tool errors in a row", async () => {
    const bad = () => fakeToolCalls({ name: "teleport", args: {} });
    const res = await run(createFakeLlm([bad(), bad(), bad()]));
    expect(res.stoppedBy).toBe("error_budget");
  });

  it("stops at the step budget and nudges once on an empty reply", async () => {
    const call = () => fakeToolCalls({ name: "calculator", args: { expression: "1+1" } });
    expect((await run(createFakeLlm([call(), call()]), "v1", 2)).stoppedBy).toBe("step_budget");
    const nudged = createFakeLlm([{ content: "" }, fakeText("done")]);
    expect((await run(nudged)).stoppedBy).toBe("answered");
    expect(nudged.calls[1]?.messages.at(-1)?.content).toContain("final answer");
  });
});

describe("handcoded: subject MCP server", () => {
  it("lists and calls the same tools over MCP", async () => {
    const [clientT, serverT] = InMemoryTransport.createLinkedPair();
    await createSubjectMcpServer(registry.only([...TOOLSETS.v1])).connect(serverT);
    const client = new Client({ name: "test", version: "0" });
    await client.connect(clientT);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).toSorted()).toEqual(["calculator", "get_orders"]);
    const res = await client.callTool({ name: "calculator", arguments: { expression: "6*7" } });
    expect(JSON.stringify(res.content)).toContain("42");
    await client.close();
  });
});
