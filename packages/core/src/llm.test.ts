import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  diffUsage,
  extractJson,
  fromOpenAiCompletion,
  LlmJsonError,
  LlmRequestError,
  splitReasoning,
  toOpenAiMessages,
} from "./llm.ts";
import {
  createFakeLlm,
  FakeScriptExhaustedError,
  fakeEmbedding,
  fakeText,
  fakeToolCalls,
} from "./llm.fake.ts";

const user = (content: string) => ({ role: "user" as const, content });

describe("splitReasoning", () => {
  it("strips a leading think block", () => {
    expect(splitReasoning("<think>\nhmm\n</think>\n\nAnswer: 4")).toEqual({
      content: "Answer: 4",
      reasoning: "hmm",
    });
  });
  it("leaves plain content alone", () => {
    expect(splitReasoning("4")).toEqual({ content: "4", reasoning: null });
    expect(splitReasoning(null)).toEqual({ content: null, reasoning: null });
  });
});

describe("extractJson", () => {
  it("parses bare JSON", () => {
    expect(extractJson('{"a":1}')).toEqual({ a: 1 });
  });
  it("parses a fenced block", () => {
    expect(extractJson('Here:\n```json\n{"a":[1,2]}\n```\nDone')).toEqual({ a: [1, 2] });
  });
  it("finds JSON surrounded by prose", () => {
    expect(extractJson('Sure! {"ok":true} hope that helps')).toEqual({ ok: true });
  });
  it("throws when there is no JSON", () => {
    expect(() => extractJson("no json here")).toThrow(SyntaxError);
  });
});

describe("chatJson", () => {
  const Schema = z.object({ count: z.number() });

  it("returns the validated value on the first try", async () => {
    const llm = createFakeLlm([fakeText('{"count":3}')]);
    const out = await llm.chatJson(Schema, { messages: [user("count")] });
    expect(out.value).toEqual({ count: 3 });
    expect(out.attempts).toBe(1);
    expect(llm.calls[0]?.jsonMode).toBe(true);
  });

  it("retries once with the validation error appended", async () => {
    const llm = createFakeLlm([fakeText('{"count":"three"}'), fakeText('{"count":3}')]);
    const out = await llm.chatJson(Schema, { messages: [user("count")] });
    expect(out.attempts).toBe(2);
    const retry = llm.calls[1]?.messages ?? [];
    expect(retry).toHaveLength(3);
    expect(retry[2]?.role).toBe("user");
    expect(retry[2]?.content).toContain("could not be used");
  });

  it("throws LlmJsonError after two bad replies", async () => {
    const llm = createFakeLlm([fakeText("nope"), fakeText("still nope")]);
    await expect(llm.chatJson(Schema, { messages: [user("count")] })).rejects.toBeInstanceOf(
      LlmJsonError,
    );
  });
});

describe("usage accounting", () => {
  it("sums tokens and calls, and computes cost from the price table", async () => {
    const llm = createFakeLlm(
      [
        { content: "a", inputTokens: 1000, outputTokens: 100 },
        { content: "b", inputTokens: 2000, outputTokens: 200 },
      ],
      { defaultModel: "m", prices: { m: { inputPerMTok: 1, outputPerMTok: 10 } } },
    );
    const before = llm.usage();
    await llm.chat({ messages: [user("x")] });
    await llm.chat({ messages: [user("y")] });
    const used = diffUsage(llm.usage(), before);
    expect(used.llmCalls).toBe(2);
    expect(used.inputTokens).toBe(3000);
    expect(used.outputTokens).toBe(300);
    expect(used.costUsd).toBeCloseTo(0.006);
  });

  it("reports cost as null once an unpriced model is used", async () => {
    const llm = createFakeLlm([fakeText("a")], { defaultModel: "unpriced" });
    await llm.chat({ messages: [user("x")] });
    expect(llm.usage().costUsd).toBeNull();
  });

  it("wraps transport errors in LlmRequestError and fails loudly when the script runs out", async () => {
    const llm = createFakeLlm([new Error("boom")]);
    await expect(llm.chat({ messages: [user("x")] })).rejects.toBeInstanceOf(LlmRequestError);
    const err = await llm.chat({ messages: [user("y")] }).catch((e: unknown) => e);
    expect((err as LlmRequestError).cause).toBeInstanceOf(FakeScriptExhaustedError);
  });
});

describe("chatWithTools", () => {
  it("passes tools through and returns raw tool calls", async () => {
    const llm = createFakeLlm([
      fakeToolCalls({ name: "get_orders", args: { status: "refunded" } }),
    ]);
    const tools = [
      {
        type: "function" as const,
        function: { name: "get_orders", description: "d", parameters: { type: "object" } },
      },
    ];
    const res = await llm.chatWithTools({ messages: [user("x")], tools });
    expect(res.toolCalls[0]?.name).toBe("get_orders");
    expect(JSON.parse(res.toolCalls[0]?.argumentsJson ?? "")).toEqual({ status: "refunded" });
    expect(res.finishReason).toBe("tool_calls");
    expect(llm.calls[0]?.toolChoice).toBe("auto");
  });
});

const cos = (a: number[], b: number[]) => a.reduce((s, v, i) => s + v * (b[i] ?? 0), 0);

describe("fakeEmbedding", () => {
  it("is deterministic and favours shared words", () => {
    const q = fakeEmbedding("refund policy for damaged items");
    expect(fakeEmbedding("refund policy for damaged items")).toEqual(q);
    expect(cos(q, fakeEmbedding("damaged items refund"))).toBeGreaterThan(
      cos(q, fakeEmbedding("shipping times to Canada")),
    );
  });
});

describe("OpenAI mapping", () => {
  it("maps our messages to SDK messages", () => {
    const out = toOpenAiMessages([
      { role: "system", content: "s" },
      {
        role: "assistant",
        content: null,
        toolCalls: [{ id: "1", name: "f", argumentsJson: "{}" }],
      },
      { role: "tool", toolCallId: "1", content: "r" },
    ]);
    expect(out[1]).toMatchObject({
      role: "assistant",
      tool_calls: [{ id: "1", type: "function" }],
    });
    expect(out[2]).toEqual({ role: "tool", tool_call_id: "1", content: "r" });
  });

  it("treats a missing content field as null (Groq omits it on tool calls)", () => {
    const resp = {
      id: "x",
      object: "chat.completion",
      created: 0,
      model: "m",
      choices: [
        {
          index: 0,
          finish_reason: "tool_calls",
          logprobs: null,
          message: { role: "assistant", tool_calls: [] },
        },
      ],
    };
    expect(fromOpenAiCompletion(resp as never, "m").content).toBeNull();
  });

  it("maps a completion with think tags, tool calls, logprobs and usage", () => {
    const resp = {
      id: "x",
      object: "chat.completion",
      created: 0,
      model: "qwen3:8b",
      choices: [
        {
          index: 0,
          finish_reason: "tool_calls",
          message: {
            role: "assistant",
            content: "<think>plan</think>ok",
            refusal: null,
            tool_calls: [
              { id: "c1", type: "function", function: { name: "f", arguments: '{"a":1}' } },
            ],
          },
          logprobs: {
            content: [
              {
                token: "ok",
                logprob: -0.1,
                bytes: null,
                top_logprobs: [{ token: "ok", logprob: -0.1, bytes: null }],
              },
            ],
            refusal: null,
          },
        },
      ],
      usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 },
    };
    const out = fromOpenAiCompletion(resp as never, "fallback");
    expect(out.content).toBe("ok");
    expect(out.reasoning).toBe("plan");
    expect(out.toolCalls).toEqual([{ id: "c1", name: "f", argumentsJson: '{"a":1}' }]);
    expect(out.logprobs?.[0]?.top[0]?.token).toBe("ok");
    expect(out.inputTokens).toBe(7);
    expect(out.model).toBe("qwen3:8b");
  });
});
