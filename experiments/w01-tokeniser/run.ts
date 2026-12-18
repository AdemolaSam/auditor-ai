/**
 * Week 1 experiment: tokeniser edge cases and next-token distributions.
 *
 *   pnpm exp:w01                      uses probes.json (falls back to probes.example.json)
 *   pnpm exp:w01 --probes my.json
 *   pnpm exp:w01 --skip-llm           tokenisation only, no endpoint needed
 *
 * Writes results.json and results.md next to this file.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createLlmFromConfig, loadConfig } from "@ta/core";
import { ProbeFile, probePrompts, renderMarkdown, tokenise, type W01Results } from "./lib.ts";

const here = dirname(fileURLToPath(import.meta.url));

function argValue(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  return idx === -1 ? undefined : process.argv[idx + 1];
}

function probePath(): string {
  const given = argValue("--probes");
  if (given) return resolve(given);
  const own = join(here, "probes.json");
  if (existsSync(own)) return own;
  console.warn(
    "probes.json not found; using probes.example.json. Copy it and write your own probes.",
  );
  return join(here, "probes.example.json");
}

async function main(): Promise<void> {
  const path = probePath();
  const file = ProbeFile.parse(JSON.parse(readFileSync(path, "utf8")));
  const skipLlm = process.argv.includes("--skip-llm");

  const results: W01Results = {
    ranAt: new Date().toISOString(),
    strings: file.strings.map((s) => ({
      id: s.id,
      group: s.group,
      text: s.text,
      prediction: s.prediction ?? null,
      tokenisations: file.encodings.map((e) => tokenise(e, s.text)),
    })),
    prompts: null,
  };

  if (!skipLlm) {
    const llm = createLlmFromConfig(loadConfig(), "subject");
    results.prompts = await probePrompts(llm, file);
    const missing = results.prompts.filter((p) => p.positions === null && p.error === null).length;
    if (missing > 0) {
      console.warn(
        `${missing} prompt(s) came back without logprobs. The endpoint may not support them; try a model on OpenRouter that does.`,
      );
    }
  }

  writeFileSync(join(here, "results.json"), `${JSON.stringify(results, null, 2)}\n`);
  writeFileSync(join(here, "results.md"), `${renderMarkdown(results)}\n`);
  console.log(`Probes: ${path}`);
  console.log(`Wrote ${join(here, "results.md")}`);
}

main().catch((err: unknown) => {
  console.error(err);
  process.exitCode = 1;
});
