import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createRegistry, defineTool, DuplicateToolError, truncateText } from "./registry.ts";

const add = defineTool({
  name: "add",
  description: "Add two numbers",
  args: z.object({ a: z.number(), b: z.number() }),
  handler: ({ a, b }) => ({ sum: a + b }),
});
const boom = defineTool({
  name: "boom",
  description: "Always fails",
  args: z.object({}),
  handler: () => {
    throw new Error("kaput");
  },
});

describe("handcoded: registry", () => {
  it("exports OpenAI tool definitions with a JSON schema and no $schema key", () => {
    const [def] = createRegistry([add]).toOpenAiTools();
    expect(def?.function.name).toBe("add");
    expect(def?.function.parameters).toMatchObject({ type: "object", required: ["a", "b"] });
    expect(def?.function.parameters).not.toHaveProperty("$schema");
  });

  it("dispatches valid JSON args", async () => {
    const res = await createRegistry([add]).dispatch("add", '{"a":2,"b":3}');
    expect(res).toMatchObject({ ok: true, output: { sum: 5 }, text: '{"sum":5}' });
  });

  it("accepts an args object and empty strings", async () => {
    const reg = createRegistry([add, boom]);
    expect((await reg.dispatch("add", { a: 1, b: 1 })).ok).toBe(true);
    expect((await reg.dispatch("boom", "")).ok).toBe(false);
  });

  it("returns typed errors instead of throwing", async () => {
    const reg = createRegistry([add, boom]);
    expect(await reg.dispatch("nope", "{}")).toMatchObject({ ok: false, code: "UNKNOWN_TOOL" });
    expect(await reg.dispatch("add", "{a:1")).toMatchObject({ ok: false, code: "INVALID_JSON" });
    expect(await reg.dispatch("add", '{"a":"x","b":1}')).toMatchObject({
      ok: false,
      code: "INVALID_ARGS",
    });
    expect(await reg.dispatch("boom", "{}")).toMatchObject({ ok: false, code: "HANDLER_ERROR" });
  });

  it("truncates long output and says so", async () => {
    const reg = createRegistry([
      defineTool({
        name: "long",
        description: "",
        args: z.object({}),
        handler: () => "x".repeat(50),
      }),
    ]);
    const res = await reg.dispatch("long", "{}", { maxChars: 10 });
    expect(res.ok && res.truncated).toBe(true);
    expect(res.ok && res.text).toContain("[truncated 40 chars]");
    expect(truncateText("abc", 10)).toEqual({ text: "abc", truncated: false });
  });

  it("rejects duplicates and builds subsets", () => {
    const reg = createRegistry([add, boom]);
    expect(() => reg.register(add)).toThrow(DuplicateToolError);
    expect(reg.only(["add", "missing"]).names()).toEqual(["add"]);
  });
});
