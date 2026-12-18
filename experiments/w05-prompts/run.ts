/**
 * Week 5 (Wei et al., 2022; Wang et al., 2023): compare prompt strategies for claim extraction.
 * Every prompts/*.md file is one strategy. Add files to add strategies.
 *
 *   pnpm exp:w05 --repeats 3 --temps 0
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createLlmFromConfig, loadConfig } from "@ta/core";
import { CLAIM_SET } from "../shared/claim-set.ts";
import {
  aggregate,
  argList,
  extractClaims,
  parseClaims,
  scoreClaims,
  type Agg,
  type ClaimScore,
} from "../shared/claims.ts";

const here = dirname(fileURLToPath(import.meta.url));

async function main() {
  const repeats = Number(argList("--repeats", "3")[0]);
  const temp = Number(argList("--temps", "0")[0]);
  const llm = createLlmFromConfig(loadConfig(), "auditor");
  const files = readdirSync(join(here, "prompts"))
    .filter((f) => f.endsWith(".md"))
    .toSorted();
  const rows: { prompt: string; agg: Agg; tokens: number }[] = [];
  for (const file of files) {
    const system = readFileSync(join(here, "prompts", file), "utf8");
    // Chain of thought writes prose before the JSON, so it cannot use JSON mode.
    const cot = file.includes("chain-of-thought");
    const before = llm.usage();
    const byRepeat: ClaimScore[][] = [];
    let parseFailures = 0;
    for (let r = 0; r < repeats; r += 1) {
      const scores: ClaimScore[] = [];
      for (const item of CLAIM_SET) {
        const res = cot
          ? await llm.chat({
              messages: [
                { role: "system", content: system },
                { role: "user", content: `Final answer:\n${item.answer}` },
              ],
              temperature: temp,
            })
          : null;
        const claims = cot
          ? parseClaims(res?.content ?? "", "json")
          : (await extractClaims(llm, system, item.answer, "json", temp)).claims;
        if (claims === null) parseFailures += 1;
        scores.push(scoreClaims(claims ?? [], item.gold));
      }
      byRepeat.push(scores);
    }
    const after = llm.usage();
    const tokens =
      after.inputTokens + after.outputTokens - before.inputTokens - before.outputTokens;
    const agg = aggregate(byRepeat, parseFailures);
    rows.push({ prompt: file, agg, tokens });
    console.log(
      `${file}: F1 ${agg.meanF1.toFixed(3)} (${agg.minF1.toFixed(3)}-${agg.maxF1.toFixed(3)}), ${tokens} tokens`,
    );
  }
  const best = rows.toSorted((a, b) => b.agg.meanF1 - a.agg.meanF1)[0];
  const md = [
    "# Week 5: prompt strategies for claim extraction",
    "",
    `Model ${llm.defaultModel}, temperature ${temp}. ${CLAIM_SET.length} gold answers x ${repeats} repeats per strategy.`,
    "",
    "| Strategy | F1 | F1 range | recall | precision | parse failures | tokens |",
    "| --- | --: | --- | --: | --: | --: | --: |",
    ...rows.map(
      (r) =>
        `| ${r.prompt} | ${r.agg.meanF1.toFixed(3)} | ${r.agg.minF1.toFixed(3)}-${r.agg.maxF1.toFixed(3)} | ${r.agg.meanRecall.toFixed(3)} | ${r.agg.meanPrecision.toFixed(3)} | ${r.agg.parseFailures} | ${r.tokens} |`,
    ),
    "",
    `Best by F1: ${best?.prompt ?? "n/a"}. Fold what made it work into packages/auditor/src/prompts/planner.md.`,
    "",
  ].join("\n");
  writeFileSync(
    join(here, "results.json"),
    `${JSON.stringify({ model: llm.defaultModel, temp, repeats, rows }, null, 2)}\n`,
  );
  writeFileSync(join(here, "results.md"), md);
  console.log(`Wrote ${join(here, "results.md")}`);
}

main().catch((err: unknown) => {
  console.error(err);
  process.exitCode = 1;
});
