import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { Verdict } from "@ta/core";

export const FailureType = z.enum([
  "contradicted",
  "unsupported",
  "fabricated_result",
  "ignored_error",
  "wrong_args",
  "skipped_required_step",
]);
export type FailureType = z.infer<typeof FailureType>;
export const FAILURE_TYPES = FailureType.options;

export const PlantedFailure = z.object({
  type: FailureType,
  /** The step the failure lives in; null when there is none (an added claim, a deleted step). */
  stepIndex: z.number().int().nullable(),
  claimText: z.string().nullable(),
  note: z.string(),
});
export type PlantedFailure = z.infer<typeof PlantedFailure>;

export const Label = z.object({
  traceId: z.string(),
  sourceTraceId: z.string(),
  expectedVerdict: Verdict,
  failures: z.array(PlantedFailure),
});
export type Label = z.infer<typeof Label>;

export function writeLabel(dir: string, label: Label): string {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${label.traceId}.json`);
  writeFileSync(path, `${JSON.stringify(Label.parse(label), null, 2)}\n`);
  return path;
}

export function readLabels(dir: string): Map<string, Label> {
  const out = new Map<string, Label>();
  for (const f of readdirSync(dir)
    .filter((x) => x.endsWith(".json"))
    .toSorted()) {
    const label = Label.parse(JSON.parse(readFileSync(join(dir, f), "utf8")));
    out.set(label.traceId, label);
  }
  return out;
}
