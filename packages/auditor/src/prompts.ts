import { readFileSync } from "node:fs";
import { sha256 } from "@ta/core";

export type PromptName = "planner" | "executor" | "baseline";
export type LoadedPrompt = { name: PromptName; text: string; hash: string };

/** Prompts live in ./prompts/*.md, are read at runtime, and their hashes go into every report. */
export function loadPrompt(name: PromptName): LoadedPrompt {
  const text = readFileSync(new URL(`./prompts/${name}.md`, import.meta.url), "utf8");
  return { name, text, hash: sha256(text).slice(0, 12) };
}
