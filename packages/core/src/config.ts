import { z } from "zod";

const positiveInt = z.coerce.number().int().positive();

export const ModelPrice = z.object({
  inputPerMTok: z.number().nonnegative(),
  outputPerMTok: z.number().nonnegative(),
});
export type ModelPrice = z.infer<typeof ModelPrice>;

const ModelPrices = z.record(z.string(), ModelPrice);

const priceTable = z
  .string()
  .optional()
  .transform((raw, ctx) => {
    if (raw === undefined || raw.trim() === "") return {};
    try {
      return ModelPrices.parse(JSON.parse(raw));
    } catch (err) {
      ctx.addIssue({
        code: "custom",
        message: `MODEL_PRICES_JSON is not a valid price table: ${(err as Error).message}`,
      });
      return z.NEVER;
    }
  });

export const ConfigSchema = z.object({
  LLM_BASE_URL: z.url().default("http://localhost:11434/v1"),
  LLM_API_KEY: z.string().min(1).default("ollama"),
  AUDITOR_MODEL: z.string().min(1).default("qwen3:8b"),
  SUBJECT_MODEL: z.string().min(1).default("qwen3:8b"),
  /** "local-hash" = offline lexical embedder, no endpoint needed. */
  EMBEDDING_MODEL: z.string().min(1).default("local-hash"),
  /** Optional separate endpoint for embeddings (e.g. local Ollama while chat runs on Groq). */
  EMBEDDING_BASE_URL: z.url().optional(),
  EMBEDDING_API_KEY: z.string().min(1).optional(),
  LLM_MAX_RETRIES: z.coerce.number().int().nonnegative().default(2),
  LLM_TIMEOUT_MS: positiveInt.default(120_000),
  MAX_EXECUTOR_STEPS: positiveInt.default(40),
  MAX_TOKENS_PER_AUDIT: positiveInt.default(60_000),
  TOOL_RESULT_TRUNCATE_CHARS: positiveInt.default(1500),
  /** Approximate tokens per request; older tool results are dropped to fit. */
  MAX_REQUEST_TOKENS: positiveInt.default(5000),
  EVAL_CONCURRENCY: positiveInt.default(3),
  MODEL_PRICES_JSON: priceTable,
});

export type Config = z.infer<typeof ConfigSchema>;

export class ConfigError extends Error {
  readonly code = "CONFIG_INVALID";
}

/**
 * Parse settings from an env-like record. Pure: pass `process.env` at the edge.
 * Load `.env` with `node --env-file=.env` or `tsx --env-file=.env`; there is no dotenv.
 */
export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const parsed = ConfigSchema.safeParse(env);
  if (!parsed.success) {
    throw new ConfigError(`Invalid configuration:\n${z.prettifyError(parsed.error)}`);
  }
  return parsed.data;
}
