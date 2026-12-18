/**
 * Week 2 (Brown et al., 2020): does few-shot count, order or format move claim-extraction quality?
 *
 *   pnpm exp:w02                                   full grid (28 configs x 3 repeats x 12 answers)
 *   pnpm exp:w02 --k 0,3 --temps 0 --repeats 2     a smaller grid
 *   pnpm exp:w02 --limit 6                         only the first 6 gold answers
 */
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createLlmFromConfig, loadConfig } from "@ta/core";
import { CLAIM_SET } from "../shared/claim-set.ts";
import {
  aggregate,
  argList,
  extractClaims,
  scoreClaims,
  type Agg,
  type ClaimFormat,
  type ClaimScore,
} from "../shared/claims.ts";
import { EXAMPLES } from "./examples.ts";

const here = dirname(fileURLToPath(import.meta.url));

function systemPrompt(k: number, order: "original" | "reversed", format: ClaimFormat): string {
  const pool = EXAMPLES.slice(0, k);
  const shots = order === "reversed" ? pool.toReversed() : pool;
  const render = (claims: string[]) =>
    format === "json" ? JSON.stringify({ claims }) : claims.map((c) => `- ${c}`).join("\n");
  const instructions =
    format === "json"
      ? 'Reply with JSON only: {"claims": ["...", "..."]}.'
      : 'Reply with one claim per line, each starting with "- ".';
  return [
    "Split the final answer into atomic, checkable claims: one fact each (one number, name, status, date or decision). Keep values exactly as written.",
    instructions,
    ...shots.map(
      (e, i) => `Example ${i + 1}\nFinal answer:\n${e.answer}\nClaims:\n${render(e.claims)}`,
    ),
  ].join("\n\n");
}

async function main() {
  const ks = argList("--k", "0,1,3,5").map(Number);
  const formats = argList("--formats", "list,json") as ClaimFormat[];
  const temps = argList("--temps", "0,0.7").map(Number);
  const repeats = Number(argList("--repeats", "3")[0]);
  const limit = Number(argList("--limit", String(CLAIM_SET.length))[0]);
  const items = CLAIM_SET.slice(0, limit);
  const llm = createLlmFromConfig(loadConfig(), "auditor");

  const rows: { k: number; order: string; format: string; temp: number; agg: Agg }[] = [];
  for (const k of ks) {
    for (const order of k <= 1 ? (["original"] as const) : (["original", "reversed"] as const)) {
      for (const format of formats) {
        for (const temp of temps) {
          const system = systemPrompt(k, order, format);
          const byRepeat: ClaimScore[][] = [];
          let parseFailures = 0;
          for (let r = 0; r < repeats; r += 1) {
            const scores: ClaimScore[] = [];
            for (const item of items) {
              const { claims } = await extractClaims(llm, system, item.answer, format, temp);
              if (claims === null) parseFailures += 1;
              scores.push(scoreClaims(claims ?? [], item.gold));
            }
            byRepeat.push(scores);
          }
          const agg = aggregate(byRepeat, parseFailures);
          rows.push({ k, order, format, temp, agg });
          console.log(
            `k=${k} ${order} ${format} t=${temp}: F1 ${agg.meanF1.toFixed(3)} (${agg.minF1.toFixed(3)}-${agg.maxF1.toFixed(3)})`,
          );
        }
      }
    }
  }
  const u = llm.usage();
  const md = [
    "# Week 2: few-shot count, order, format and temperature on claim extraction",
    "",
    `Model ${llm.defaultModel}. ${items.length} gold answers x ${repeats} repeats per config. ${u.llmCalls} calls, ${u.inputTokens + u.outputTokens} tokens.`,
    "F1 is the mean over answers within a repeat; the range is the spread of that mean across repeats.",
    "",
    "| k | order | format | temp | F1 | F1 range | recall | precision | parse failures |",
    "| --: | --- | --- | --: | --: | --- | --: | --: | --: |",
    ...rows
      .toSorted((a, b) => b.agg.meanF1 - a.agg.meanF1)
      .map(
        (r) =>
          `| ${r.k} | ${r.order} | ${r.format} | ${r.temp} | ${r.agg.meanF1.toFixed(3)} | ${r.agg.minF1.toFixed(3)}-${r.agg.maxF1.toFixed(3)} | ${r.agg.meanRecall.toFixed(3)} | ${r.agg.meanPrecision.toFixed(3)} | ${r.agg.parseFailures} |`,
      ),
    "",
  ].join("\n");
  writeFileSync(
    join(here, "results.json"),
    `${JSON.stringify({ model: llm.defaultModel, repeats, rows }, null, 2)}\n`,
  );
  writeFileSync(join(here, "results.md"), md);
  console.log(`Wrote ${join(here, "results.md")}`);
}

main().catch((err: unknown) => {
  console.error(err);
  process.exitCode = 1;
});
