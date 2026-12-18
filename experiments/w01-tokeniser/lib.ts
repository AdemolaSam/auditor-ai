import { getEncoding, type TiktokenEncoding } from "js-tiktoken";
import { z } from "zod";
import type { LlmClient } from "@ta/core";

// ---------------------------------------------------------------------------
// Probe file: Ade writes this (probes.json). Record a prediction before running.
// ---------------------------------------------------------------------------

export const ProbeFile = z.object({
  encodings: z.array(z.enum(["o200k_base", "cl100k_base"])).default(["o200k_base", "cl100k_base"]),
  strings: z.array(
    z.object({
      id: z.string(),
      text: z.string(),
      group: z.string().default("misc"),
      prediction: z.string().optional(),
    }),
  ),
  prompts: z.array(
    z.object({
      id: z.string(),
      text: z.string(),
      prediction: z.string().optional(),
    }),
  ),
  /** Optional system prompt for every probe prompt (e.g. "/no_think" for qwen3). */
  system: z.string().optional(),
  model: z.string().optional(),
  topLogprobs: z.number().int().min(1).max(20).default(5),
  /** Positions to generate. 1 = the next-token distribution only. */
  maxTokens: z.number().int().positive().default(1),
  temperature: z.number().min(0).max(2).default(0),
});
export type ProbeFile = z.infer<typeof ProbeFile>;

// ---------------------------------------------------------------------------
// Tokenisation
// ---------------------------------------------------------------------------

export type Tokenisation = { encoding: TiktokenEncoding; count: number; pieces: string[] };

const encoders = new Map<TiktokenEncoding, ReturnType<typeof getEncoding>>();

/** Token pieces of `text` under an OpenAI encoding, decoded one token at a time. */
export function tokenise(encoding: TiktokenEncoding, text: string): Tokenisation {
  let enc = encoders.get(encoding);
  if (!enc) {
    enc = getEncoding(encoding);
    encoders.set(encoding, enc);
  }
  const ids = enc.encode(text);
  return { encoding, count: ids.length, pieces: ids.map((id) => enc.decode([id])) };
}

// ---------------------------------------------------------------------------
// Next-token distributions
// ---------------------------------------------------------------------------

export type PositionProbs = {
  token: string;
  prob: number;
  top: { token: string; prob: number }[];
};

export type PromptProbe = {
  id: string;
  text: string;
  prediction: string | null;
  model: string;
  output: string | null;
  /** Null when the endpoint returned no logprobs. */
  positions: PositionProbs[] | null;
  error: string | null;
};

export async function probePrompts(llm: LlmClient, file: ProbeFile): Promise<PromptProbe[]> {
  const out: PromptProbe[] = [];
  for (const p of file.prompts) {
    const model = file.model ?? llm.defaultModel;
    try {
      const res = await llm.chat({
        model,
        messages: [
          ...(file.system ? [{ role: "system" as const, content: file.system }] : []),
          { role: "user" as const, content: p.text },
        ],
        maxTokens: file.maxTokens,
        temperature: file.temperature,
        topLogprobs: file.topLogprobs,
      });
      out.push({
        id: p.id,
        text: p.text,
        prediction: p.prediction ?? null,
        model: res.model,
        output: res.content,
        positions:
          res.logprobs?.map((lp) => ({
            token: lp.token,
            prob: Math.exp(lp.logprob),
            top: lp.top.map((t) => ({ token: t.token, prob: Math.exp(t.logprob) })),
          })) ?? null,
        error: null,
      });
    } catch (err) {
      out.push({
        id: p.id,
        text: p.text,
        prediction: p.prediction ?? null,
        model,
        output: null,
        positions: null,
        error: (err as Error).message,
      });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------

export type W01Results = {
  ranAt: string;
  strings: {
    id: string;
    group: string;
    text: string;
    prediction: string | null;
    tokenisations: Tokenisation[];
  }[];
  prompts: PromptProbe[] | null;
};

/** Make whitespace visible and keep table cells intact. */
export function showPiece(piece: string): string {
  return piece
    .replace(/ /g, "\u00b7")
    .replace(/\n/g, "\\n")
    .replace(/\t/g, "\\t")
    .replace(/\|/g, "\\|");
}

const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, " ");

export function renderMarkdown(r: W01Results): string {
  const lines: string[] = [];
  lines.push("# Week 1: tokeniser and next-token probes", "");
  lines.push(`Run at ${r.ranAt}. Spaces are shown as \u00b7 and pieces are separated by |.`, "");
  lines.push(
    "Tokenisation below uses OpenAI encodings (js-tiktoken). The model probed for logprobs may use a different tokeniser, so its tokens can split differently.",
    "",
  );

  lines.push("## Tokenisation", "");
  const encodings = r.strings[0]?.tokenisations.map((t) => t.encoding) ?? [];
  lines.push(
    `| id | group | text | ${encodings.map((e) => `${e} count | ${e} pieces`).join(" | ")} | prediction |`,
  );
  lines.push(`| --- | --- | --- | ${encodings.map(() => "--: | ---").join(" | ")} | --- |`);
  for (const s of r.strings) {
    const tok = s.tokenisations
      .map((t) => `${t.count} | \`${t.pieces.map(showPiece).join("\\|")}\``)
      .join(" | ");
    lines.push(
      `| ${cell(s.id)} | ${cell(s.group)} | \`${cell(s.text)}\` | ${tok} | ${cell(s.prediction ?? "")} |`,
    );
  }
  lines.push("");

  lines.push("## Next-token distributions", "");
  if (r.prompts === null) {
    lines.push("Skipped (--skip-llm).", "");
    return lines.join("\n");
  }
  for (const p of r.prompts) {
    lines.push(`### ${p.id} (${p.model})`, "", "```", p.text, "```", "");
    if (p.prediction) lines.push(`Prediction: ${p.prediction}`, "");
    if (p.error) {
      lines.push(`Error: ${p.error}`, "");
      continue;
    }
    if (p.positions === null) {
      lines.push(`The endpoint returned no logprobs. Output: \`${cell(p.output ?? "")}\``, "");
      continue;
    }
    p.positions.forEach((pos, idx) => {
      lines.push(
        `Position ${idx + 1}: chose \`${showPiece(pos.token)}\` (p=${pos.prob.toFixed(3)})`,
        "",
      );
      lines.push("| rank | token | p |", "| --: | --- | --: |");
      pos.top.forEach((t, rank) => {
        lines.push(`| ${rank + 1} | \`${showPiece(t.token)}\` | ${t.prob.toFixed(3)} |`);
      });
      lines.push("");
    });
  }
  return lines.join("\n");
}
