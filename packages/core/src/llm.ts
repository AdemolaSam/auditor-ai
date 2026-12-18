import OpenAI from "openai";
import { z } from "zod";
import type { Config, ModelPrice } from "./config.ts";

// ---------------------------------------------------------------------------
// Types. These are ours, not the SDK's, so hand-coded loops and FakeLlm never
// depend on SDK shapes.
// ---------------------------------------------------------------------------

export type ToolCall = {
  id: string;
  name: string;
  /** Raw JSON string as the model produced it. The caller validates it. */
  argumentsJson: string;
};

export type Message =
  | { role: "system"; content: string }
  | { role: "user"; content: string }
  | { role: "assistant"; content: string | null; toolCalls?: ToolCall[] }
  | { role: "tool"; toolCallId: string; content: string };

/** OpenAI function-tool definition, as the registry exports it. */
export type ToolDefinition = {
  type: "function";
  function: { name: string; description: string; parameters: Record<string, unknown> };
};

export type ToolChoice = "auto" | "none" | "required" | { name: string };

export type ChatRequest = {
  messages: Message[];
  /** Defaults to the client's default model. */
  model?: string;
  temperature?: number;
  maxTokens?: number;
  /** Ask for log probabilities with this many alternatives per position (1 to 20). */
  topLogprobs?: number;
  /** Ask the endpoint for a JSON object response (`response_format: json_object`). */
  jsonMode?: boolean;
  tools?: ToolDefinition[];
  toolChoice?: ToolChoice;
};

export type TokenLogprob = {
  token: string;
  logprob: number;
  top: { token: string; logprob: number }[];
};

export type ChatResult = {
  /** Answer text with any leading <think>...</think> block removed. */
  content: string | null;
  /** Reasoning text: a stripped <think> block or the provider's reasoning field. */
  reasoning: string | null;
  toolCalls: ToolCall[];
  finishReason: string | null;
  /** Per generated token; null when not requested or not supported by the endpoint. */
  logprobs: TokenLogprob[] | null;
  model: string;
  inputTokens: number;
  outputTokens: number;
  wallMs: number;
};

export type EmbedResult = {
  vectors: number[][];
  model: string;
  inputTokens: number;
};

export type TransportChatResult = Omit<ChatResult, "wallMs">;

/** The only part that talks to the network. Swapped for a scripted one in tests. */
export interface LlmTransport {
  complete(req: ChatRequest & { model: string }): Promise<TransportChatResult>;
  embed(texts: string[], model: string): Promise<EmbedResult>;
}

export type UsageTotals = {
  inputTokens: number;
  outputTokens: number;
  llmCalls: number;
  embedCalls: number;
  embedTokens: number;
  /** Null when any chat call used a model missing from the price table. */
  costUsd: number | null;
  wallMs: number;
};

export type ChatJsonResult<T> = { value: T; result: ChatResult; attempts: number };

export interface LlmClient {
  readonly defaultModel: string;
  readonly embeddingModel: string;
  chat(req: ChatRequest): Promise<ChatResult>;
  /**
   * Chat, then parse the reply as JSON and validate it with `schema`. On failure,
   * retry once with the validation error appended; then throw LlmJsonError.
   */
  chatJson<S extends z.ZodType>(schema: S, req: ChatRequest): Promise<ChatJsonResult<z.infer<S>>>;
  /** Chat with tools. Tool-call arguments come back unvalidated, as raw JSON strings. */
  chatWithTools(req: ChatRequest & { tools: ToolDefinition[] }): Promise<ChatResult>;
  embed(texts: string[], model?: string): Promise<EmbedResult>;
  /** Running totals since the client was created. Use diffUsage for a window. */
  usage(): UsageTotals;
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export class LlmRequestError extends Error {
  readonly code = "LLM_REQUEST_FAILED";
}

/**
 * Some providers (Groq) validate the model's tool calls themselves and answer
 * 400 "tool call validation failed" when the model names a tool that does not exist.
 * That is a bad tool call, not an outage: callers should let the model try again.
 */
export function isToolCallRejection(err: unknown): boolean {
  return err instanceof LlmRequestError && /tool call validation failed/i.test(err.message);
}

export class LlmJsonError extends Error {
  readonly code = "LLM_JSON_INVALID";
  constructor(
    message: string,
    readonly lastContent: string | null,
    readonly attempts: number,
  ) {
    super(message);
  }
}

// ---------------------------------------------------------------------------
// Pure helpers (exported for tests and reuse)
// ---------------------------------------------------------------------------

const THINK_BLOCK = /^\s*<think>([\s\S]*?)<\/think>\s*/;

/** Split a leading <think>...</think> block (qwen3, deepseek-r1 style) from the answer. */
export function splitReasoning(content: string | null): {
  content: string | null;
  reasoning: string | null;
} {
  if (content === null) return { content: null, reasoning: null };
  const match = THINK_BLOCK.exec(content);
  if (!match) return { content, reasoning: null };
  return { content: content.slice(match[0].length), reasoning: (match[1] ?? "").trim() };
}

/**
 * Pull a JSON value out of model text: a ```json fenced block if present,
 * otherwise the span from the first `{` or `[` to the last matching closer.
 */
export function extractJson(text: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text);
  const candidate = fenced ? (fenced[1] ?? "") : text;
  const trimmed = candidate.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.search(/[[{]/);
    if (start === -1) throw new SyntaxError("no JSON object or array found in reply");
    const closer = trimmed[start] === "{" ? "}" : "]";
    const end = trimmed.lastIndexOf(closer);
    if (end <= start) throw new SyntaxError("unterminated JSON in reply");
    return JSON.parse(trimmed.slice(start, end + 1));
  }
}

export function costOf(
  model: string,
  inputTokens: number,
  outputTokens: number,
  prices: Record<string, ModelPrice>,
): number | null {
  const price = prices[model];
  if (!price) return null;
  return (inputTokens * price.inputPerMTok + outputTokens * price.outputPerMTok) / 1_000_000;
}

export function emptyUsage(): UsageTotals {
  return {
    inputTokens: 0,
    outputTokens: 0,
    llmCalls: 0,
    embedCalls: 0,
    embedTokens: 0,
    costUsd: 0,
    wallMs: 0,
  };
}

/** Usage between two snapshots of the same client: `after - before`. */
export function diffUsage(after: UsageTotals, before: UsageTotals): UsageTotals {
  return {
    inputTokens: after.inputTokens - before.inputTokens,
    outputTokens: after.outputTokens - before.outputTokens,
    llmCalls: after.llmCalls - before.llmCalls,
    embedCalls: after.embedCalls - before.embedCalls,
    embedTokens: after.embedTokens - before.embedTokens,
    costUsd:
      after.costUsd === null || before.costUsd === null ? null : after.costUsd - before.costUsd,
    wallMs: after.wallMs - before.wallMs,
  };
}

// ---------------------------------------------------------------------------
// Client (transport-agnostic: the same logic runs against OpenAI and FakeLlm)
// ---------------------------------------------------------------------------

export type CreateLlmClientOptions = {
  transport: LlmTransport;
  defaultModel: string;
  embeddingModel: string;
  /** Embeddings may come from another endpoint (Groq has none). Defaults to `transport`. */
  embedTransport?: LlmTransport;
  prices?: Record<string, ModelPrice>;
};

export function createLlmClient(opts: CreateLlmClientOptions): LlmClient {
  const prices = opts.prices ?? {};
  const totals = emptyUsage();

  async function chat(req: ChatRequest): Promise<ChatResult> {
    const model = req.model ?? opts.defaultModel;
    const started = performance.now();
    let raw: TransportChatResult;
    try {
      raw = await opts.transport.complete({ ...req, model });
    } catch (err) {
      if (err instanceof LlmRequestError) throw err;
      throw new LlmRequestError(`chat request to ${model} failed: ${(err as Error).message}`, {
        cause: err,
      });
    }
    const wallMs = performance.now() - started;
    totals.inputTokens += raw.inputTokens;
    totals.outputTokens += raw.outputTokens;
    totals.llmCalls += 1;
    totals.wallMs += wallMs;
    const cost = costOf(raw.model, raw.inputTokens, raw.outputTokens, prices);
    totals.costUsd = totals.costUsd === null || cost === null ? null : totals.costUsd + cost;
    return { ...raw, wallMs };
  }

  async function chatJson<S extends z.ZodType>(
    schema: S,
    req: ChatRequest,
  ): Promise<ChatJsonResult<z.infer<S>>> {
    const messages = [...req.messages];
    let last: ChatResult | null = null;
    let lastError = "";
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      last = await chat({ ...req, jsonMode: req.jsonMode ?? true, messages });
      try {
        if (last.content === null || last.content.trim() === "") {
          throw new Error("reply was empty");
        }
        const parsed = schema.safeParse(extractJson(last.content));
        if (parsed.success) return { value: parsed.data, result: last, attempts: attempt };
        lastError = z.prettifyError(parsed.error);
      } catch (err) {
        lastError = (err as Error).message;
      }
      messages.push(
        { role: "assistant", content: last.content },
        {
          role: "user",
          content: `Your previous reply could not be used:\n${lastError}\nReply again with only the corrected JSON.`,
        },
      );
    }
    throw new LlmJsonError(
      `model output failed validation after 2 attempts: ${lastError}`,
      last?.content ?? null,
      2,
    );
  }

  async function embed(texts: string[], model?: string): Promise<EmbedResult> {
    const useModel = model ?? opts.embeddingModel;
    const started = performance.now();
    let result: EmbedResult;
    try {
      result = await (opts.embedTransport ?? opts.transport).embed(texts, useModel);
    } catch (err) {
      throw new LlmRequestError(
        `embedding request to ${useModel} failed: ${(err as Error).message}`,
        {
          cause: err,
        },
      );
    }
    totals.embedCalls += 1;
    totals.embedTokens += result.inputTokens;
    totals.wallMs += performance.now() - started;
    return result;
  }

  return {
    defaultModel: opts.defaultModel,
    embeddingModel: opts.embeddingModel,
    chat,
    chatJson,
    chatWithTools: (req) => chat({ ...req, toolChoice: req.toolChoice ?? "auto" }),
    embed,
    usage: () => ({ ...totals }),
  };
}

// ---------------------------------------------------------------------------
// OpenAI-compatible transport (OpenAI, OpenRouter, Ollama)
// ---------------------------------------------------------------------------

type SdkMessage = OpenAI.Chat.Completions.ChatCompletionMessageParam;
type SdkCompletion = OpenAI.Chat.Completions.ChatCompletion;

export function toOpenAiMessages(messages: Message[]): SdkMessage[] {
  return messages.map((m): SdkMessage => {
    switch (m.role) {
      case "system":
      case "user":
        return { role: m.role, content: m.content };
      case "assistant":
        return {
          role: "assistant",
          content: m.content,
          ...(m.toolCalls && m.toolCalls.length > 0
            ? {
                tool_calls: m.toolCalls.map((tc) => ({
                  id: tc.id,
                  type: "function" as const,
                  function: { name: tc.name, arguments: tc.argumentsJson },
                })),
              }
            : {}),
        };
      case "tool":
        return { role: "tool", tool_call_id: m.toolCallId, content: m.content };
    }
  });
}

function readString(obj: unknown, key: string): string | null {
  if (typeof obj !== "object" || obj === null) return null;
  const value = (obj as Record<string, unknown>)[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

export function fromOpenAiCompletion(
  resp: SdkCompletion,
  requestedModel: string,
): TransportChatResult {
  const choice = resp.choices[0];
  if (!choice) throw new LlmRequestError("completion had no choices");
  const message = choice.message;
  const split = splitReasoning(message.content ?? null);
  // OpenRouter uses `reasoning`, some servers use `reasoning_content`.
  const providerReasoning =
    readString(message, "reasoning") ?? readString(message, "reasoning_content");
  const toolCalls: ToolCall[] = (message.tool_calls ?? []).flatMap((tc) =>
    tc.type === "function"
      ? [{ id: tc.id, name: tc.function.name, argumentsJson: tc.function.arguments }]
      : [],
  );
  const logprobs: TokenLogprob[] | null =
    choice.logprobs?.content?.map((lp) => ({
      token: lp.token,
      logprob: lp.logprob,
      top: (lp.top_logprobs ?? []).map((t) => ({ token: t.token, logprob: t.logprob })),
    })) ?? null;
  return {
    content: split.content,
    reasoning: providerReasoning ?? split.reasoning,
    toolCalls,
    finishReason: choice.finish_reason ?? null,
    logprobs: logprobs && logprobs.length > 0 ? logprobs : null,
    model: resp.model || requestedModel,
    inputTokens: resp.usage?.prompt_tokens ?? 0,
    outputTokens: resp.usage?.completion_tokens ?? 0,
  };
}

export type OpenAiTransportOptions = {
  baseURL: string;
  apiKey: string;
  maxRetries: number;
  timeoutMs: number;
};

export function createOpenAiTransport(opts: OpenAiTransportOptions): LlmTransport {
  const client = new OpenAI({
    baseURL: opts.baseURL,
    apiKey: opts.apiKey,
    maxRetries: opts.maxRetries,
    timeout: opts.timeoutMs,
  });

  return {
    async complete(req) {
      const toolChoice =
        req.toolChoice === undefined
          ? undefined
          : typeof req.toolChoice === "string"
            ? req.toolChoice
            : { type: "function" as const, function: { name: req.toolChoice.name } };
      const resp = await client.chat.completions.create({
        model: req.model,
        messages: toOpenAiMessages(req.messages),
        ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
        // max_tokens is the field most OpenAI-compatible servers accept.
        ...(req.maxTokens !== undefined ? { max_tokens: req.maxTokens } : {}),
        ...(req.topLogprobs !== undefined ? { logprobs: true, top_logprobs: req.topLogprobs } : {}),
        ...(req.jsonMode ? { response_format: { type: "json_object" as const } } : {}),
        ...(req.tools && req.tools.length > 0 ? { tools: req.tools } : {}),
        ...(toolChoice !== undefined && req.tools && req.tools.length > 0
          ? { tool_choice: toolChoice }
          : {}),
        stream: false,
      });
      return fromOpenAiCompletion(resp, req.model);
    },

    async embed(texts, model) {
      const resp = await client.embeddings.create({ model, input: texts });
      const vectors = resp.data.toSorted((a, b) => a.index - b.index).map((d) => d.embedding);
      return { vectors, model: resp.model || model, inputTokens: resp.usage?.prompt_tokens ?? 0 };
    },
  };
}

/** Name of the built-in embedder that needs no network: hashed bag of words. */
export const LOCAL_HASH_EMBEDDING = "local-hash";

/**
 * Deterministic embedding: hashed bag of lowercase words, L2-normalised.
 * Purely lexical, but texts that share words score higher, so RAG works offline.
 */
export function hashEmbedding(text: string, dims = 256): number[] {
  const vec: number[] = Array.from({ length: dims }, () => 0);
  for (const word of text.toLowerCase().match(/[a-z0-9]+/g) ?? []) {
    let h = 2166136261;
    for (let i = 0; i < word.length; i += 1) {
      h ^= word.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    const idx = Math.abs(h) % dims;
    vec[idx] = (vec[idx] ?? 0) + 1;
  }
  const norm = Math.sqrt(vec.reduce((sum, v) => sum + v * v, 0)) || 1;
  return vec.map((v) => v / norm);
}

export function createHashEmbedTransport(dims = 256): LlmTransport {
  return {
    complete() {
      return Promise.reject(new LlmRequestError("the local-hash transport only embeds"));
    },
    embed(texts, model) {
      return Promise.resolve({
        vectors: texts.map((t) => hashEmbedding(t, dims)),
        model,
        inputTokens: 0,
      });
    },
  };
}

/** Build a client from config. `role` picks the default chat model. */
export function createLlmFromConfig(config: Config, role: "auditor" | "subject"): LlmClient {
  const chatTransport = createOpenAiTransport({
    baseURL: config.LLM_BASE_URL,
    apiKey: config.LLM_API_KEY,
    maxRetries: config.LLM_MAX_RETRIES,
    timeoutMs: config.LLM_TIMEOUT_MS,
  });
  const embedTransport =
    config.EMBEDDING_MODEL === LOCAL_HASH_EMBEDDING
      ? createHashEmbedTransport()
      : config.EMBEDDING_BASE_URL
        ? createOpenAiTransport({
            baseURL: config.EMBEDDING_BASE_URL,
            apiKey: config.EMBEDDING_API_KEY ?? config.LLM_API_KEY,
            maxRetries: config.LLM_MAX_RETRIES,
            timeoutMs: config.LLM_TIMEOUT_MS,
          })
        : chatTransport;
  return createLlmClient({
    transport: chatTransport,
    embedTransport,
    defaultModel: role === "auditor" ? config.AUDITOR_MODEL : config.SUBJECT_MODEL,
    embeddingModel: config.EMBEDDING_MODEL,
    prices: config.MODEL_PRICES_JSON,
  });
}
