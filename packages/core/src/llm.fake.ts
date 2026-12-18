import type { ModelPrice } from "./config.ts";
import {
  createLlmClient,
  hashEmbedding,
  type ChatRequest,
  type EmbedResult,
  type LlmClient,
  type LlmTransport,
  type Message,
  type ToolCall,
  type TransportChatResult,
} from "./llm.ts";

/**
 * One scripted reply: a partial result, a function of the request, or an Error
 * to throw (simulates a failed request).
 */
export type FakeReply =
  | Partial<TransportChatResult>
  | ((req: ChatRequest & { model: string }, callIndex: number) => Partial<TransportChatResult>)
  | Error;

export type FakeLlm = LlmClient & {
  /** Every chat request received, in order, with the model filled in. */
  readonly calls: (ChatRequest & { model: string })[];
  /** Every embed call's input texts, in order. */
  readonly embedCalls: string[][];
  /** Scripted replies not used yet. */
  remaining(): number;
};

export type FakeLlmOptions = {
  defaultModel?: string;
  embeddingModel?: string;
  embedDims?: number;
  prices?: Record<string, ModelPrice>;
};

export class FakeScriptExhaustedError extends Error {
  readonly code = "FAKE_SCRIPT_EXHAUSTED";
}

/** Rough token estimate so usage accounting has non-zero numbers in tests. */
export function approxTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

function messageText(m: Message): string {
  if (m.role === "assistant") {
    return (m.content ?? "") + (m.toolCalls ?? []).map((t) => t.argumentsJson).join("");
  }
  return m.content;
}

/** A reply with plain text content. */
export function fakeText(content: string): Partial<TransportChatResult> {
  return { content };
}

let fakeIdCounter = 0;

/** A reply that calls one or more tools. `args` objects are JSON-encoded for you. */
export function fakeToolCalls(
  ...calls: { name: string; args: unknown; id?: string }[]
): Partial<TransportChatResult> {
  const toolCalls: ToolCall[] = calls.map((c) => {
    fakeIdCounter += 1;
    return {
      id: c.id ?? `call_${fakeIdCounter}`,
      name: c.name,
      argumentsJson: JSON.stringify(c.args),
    };
  });
  return { content: null, toolCalls, finishReason: "tool_calls" };
}

/** A reply whose tool-call arguments are a raw (possibly malformed) string. */
export function fakeRawToolCall(
  name: string,
  argumentsJson: string,
  id = "call_raw",
): Partial<TransportChatResult> {
  return { content: null, toolCalls: [{ id, name, argumentsJson }], finishReason: "tool_calls" };
}

/** Deterministic embedding for tests; same as the local-hash embedder. */
export function fakeEmbedding(text: string, dims = 64): number[] {
  return hashEmbedding(text, dims);
}

/** LlmClient backed by a script instead of the network. Tests never call a real LLM. */
export function createFakeLlm(script: FakeReply[], opts: FakeLlmOptions = {}): FakeLlm {
  const queue = [...script];
  const calls: (ChatRequest & { model: string })[] = [];
  const embedCalls: string[][] = [];
  const dims = opts.embedDims ?? 64;

  const transport: LlmTransport = {
    async complete(req) {
      const index = calls.length;
      calls.push({ ...req, messages: [...req.messages] });
      const next = queue.shift();
      if (next === undefined) {
        throw new FakeScriptExhaustedError(`FakeLlm script exhausted at call ${index + 1}`);
      }
      if (next instanceof Error) throw next;
      const partial = typeof next === "function" ? next(req, index) : next;
      const content = partial.content ?? null;
      const toolCalls = partial.toolCalls ?? [];
      return {
        content,
        reasoning: partial.reasoning ?? null,
        toolCalls,
        finishReason: partial.finishReason ?? (toolCalls.length > 0 ? "tool_calls" : "stop"),
        logprobs: partial.logprobs ?? null,
        model: partial.model ?? req.model,
        inputTokens: partial.inputTokens ?? approxTokens(req.messages.map(messageText).join("\n")),
        outputTokens:
          partial.outputTokens ??
          approxTokens((content ?? "") + toolCalls.map((t) => t.argumentsJson).join("")),
      };
    },
    async embed(texts, model): Promise<EmbedResult> {
      embedCalls.push(texts);
      return {
        vectors: texts.map((t) => fakeEmbedding(t, dims)),
        model,
        inputTokens: texts.reduce((s, t) => s + approxTokens(t), 0),
      };
    },
  };

  const client = createLlmClient({
    transport,
    defaultModel: opts.defaultModel ?? "fake-model",
    embeddingModel: opts.embeddingModel ?? "fake-embed",
    prices: opts.prices ?? {},
  });

  return Object.assign(client, {
    calls,
    embedCalls,
    remaining: () => queue.length,
  });
}
