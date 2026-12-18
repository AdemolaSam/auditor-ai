import { approxEqual, extractJson, extractNumbers, type LlmClient } from "@ta/core";
import type { GoldClaim } from "./claim-set.ts";

export type ClaimFormat = "list" | "json";

/** Pull claims out of a reply: a JSON {"claims": [...]} (strings or {text}) or a bullet list. */
export function parseClaims(reply: string, format: ClaimFormat): string[] | null {
  if (format === "json") {
    try {
      const value = extractJson(reply) as { claims?: unknown };
      if (!Array.isArray(value.claims)) return null;
      return value.claims
        .map((c) =>
          typeof c === "string"
            ? c
            : typeof c === "object" && c !== null && "text" in c
              ? String((c as { text: unknown }).text)
              : "",
        )
        .filter((c) => c.trim() !== "");
    } catch {
      return null;
    }
  }
  const lines = reply
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => /^([-*]|\d+[.)])\s+/.test(l))
    .map((l) => l.replace(/^([-*]|\d+[.)])\s+/, ""));
  return lines.length > 0 ? lines : null;
}

function keyIn(key: string, text: string): boolean {
  const k = key.toLowerCase();
  if (/^\d[\d,.]*$/.test(k)) {
    const target = Number(k.replace(/,/g, ""));
    return extractNumbers(text).some((n) => approxEqual(n, target, 0, 0.001));
  }
  return text.toLowerCase().includes(k);
}

export type ClaimScore = {
  recall: number;
  precision: number;
  f1: number;
  predicted: number;
  gold: number;
};

/** A gold claim is covered when one predicted claim contains all its keys. */
export function scoreClaims(predicted: string[], gold: GoldClaim[]): ClaimScore {
  const covers = (p: string, g: GoldClaim) => g.keys.every((k) => keyIn(k, p));
  const recalled = gold.filter((g) => predicted.some((p) => covers(p, g))).length;
  const precise = predicted.filter((p) => gold.some((g) => covers(p, g))).length;
  const recall = gold.length === 0 ? 1 : recalled / gold.length;
  const precision = predicted.length === 0 ? 0 : precise / predicted.length;
  const f1 = recall + precision === 0 ? 0 : (2 * recall * precision) / (recall + precision);
  return { recall, precision, f1, predicted: predicted.length, gold: gold.length };
}

export async function extractClaims(
  llm: LlmClient,
  system: string,
  answer: string,
  format: ClaimFormat,
  temperature: number,
): Promise<{ claims: string[] | null; raw: string }> {
  const res = await llm.chat({
    messages: [
      { role: "system", content: system },
      { role: "user", content: `Final answer:\n${answer}` },
    ],
    temperature,
    ...(format === "json" ? { jsonMode: true } : {}),
  });
  const raw = res.content ?? "";
  return { claims: parseClaims(raw, format), raw };
}

export type Agg = {
  meanF1: number;
  minF1: number;
  maxF1: number;
  meanRecall: number;
  meanPrecision: number;
  parseFailures: number;
  n: number;
};

/** Mean over items within a repeat, then the spread of those means across repeats. */
export function aggregate(byRepeat: ClaimScore[][], parseFailures: number): Agg {
  const repeatF1 = byRepeat.map((rs) => rs.reduce((s, r) => s + r.f1, 0) / Math.max(rs.length, 1));
  const all = byRepeat.flat();
  const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / Math.max(xs.length, 1);
  return {
    meanF1: mean(repeatF1),
    minF1: Math.min(...repeatF1),
    maxF1: Math.max(...repeatF1),
    meanRecall: mean(all.map((r) => r.recall)),
    meanPrecision: mean(all.map((r) => r.precision)),
    parseFailures,
    n: all.length,
  };
}

export function argList(flag: string, fallback: string): string[] {
  const idx = process.argv.indexOf(flag);
  const raw = idx === -1 ? fallback : (process.argv[idx + 1] ?? fallback);
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}
