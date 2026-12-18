import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FAILURE_TYPES } from "./labels.ts";
import type { GroupMetrics, Ratio } from "./metrics.ts";
import type { CaseResult } from "./scorer.ts";

export type RunMeta = {
  startedAt: string;
  caseSet: string;
  repeats: number;
  memory: boolean;
  promptHashes: Record<string, string>;
  auditorVersion: string;
};

const pct = (r: Ratio) =>
  r.rate === null ? "n/a" : `${r.hits}/${r.total} (${Math.round(r.rate * 100)}%)`;
const spread = (xs: number[]) =>
  xs.length === 0
    ? "n/a"
    : `${Math.round(Math.min(...xs) * 100)}-${Math.round(Math.max(...xs) * 100)}%`;
const num = (n: number, d = 0) => n.toFixed(d);

export function renderMetricsMarkdown(
  meta: RunMeta,
  groups: GroupMetrics[],
  results: CaseResult[],
): string {
  const L: string[] = [];
  L.push(`# Eval run ${meta.startedAt}`, "");
  L.push(
    `Cases: ${meta.caseSet}. Repeats: ${meta.repeats}. Memory: ${meta.memory ? "on" : "off"}. Auditor ${meta.auditorVersion}. Prompts: ${Object.entries(
      meta.promptHashes,
    )
      .map(([k, v]) => `${k} ${v}`)
      .join(", ")}.`,
    "",
    "Counts are shown next to rates. With this few cases, treat differences smaller than the spread across repeats as noise.",
    "",
  );

  L.push("## Summary", "");
  L.push(
    "| Auditor | Model | Verdict accuracy | Spread across repeats | Recall (all types) | Localisation | False positives (clean) | Escalated (clean) | Escalated (failing) | Errors |",
  );
  L.push("| --- | --- | --- | --- | --- | --- | --- | --- | --- | --: |");
  for (const g of groups) {
    L.push(
      `| ${g.auditor} | ${g.model} | ${pct(g.verdictAccuracy)} | ${spread(g.accuracyByRepeat)} | ${pct(g.overallRecall)} | ${pct(g.localisation)} | ${pct(g.falsePositiveRate)} | ${pct(g.escalationClean)} | ${pct(g.escalationFailing)} | ${g.errors} |`,
    );
  }
  L.push("");

  L.push("## Cost against accuracy", "");
  L.push(
    "| Auditor | Model | Verdict accuracy | Mean tokens in | Mean tokens out | Mean LLM calls | Mean tool calls | Mean seconds | Mean cost (USD) |",
  );
  L.push("| --- | --- | --- | --: | --: | --: | --: | --: | --: |");
  for (const g of groups) {
    L.push(
      `| ${g.auditor} | ${g.model} | ${pct(g.verdictAccuracy)} | ${num(g.cost.meanInputTokens)} | ${num(g.cost.meanOutputTokens)} | ${num(g.cost.meanLlmCalls, 1)} | ${num(g.cost.meanToolCalls, 1)} | ${num(g.cost.meanWallMs / 1000, 1)} | ${g.cost.meanCostUsd === null ? "n/a" : g.cost.meanCostUsd.toFixed(4)} |`,
    );
  }
  L.push("");

  const agents = groups.filter((g) => g.auditor.startsWith("agent"));
  const deltas = agents.flatMap((a) => {
    const b = groups.find((g) => g.auditor === "baseline" && g.model === a.model);
    return b ? [[a, b] as const] : [];
  });
  if (deltas.length > 0) {
    L.push("## Agent minus baseline (H1)", "");
    L.push("| Model | Verdict accuracy | Recall | False positive rate | Mean tokens (in + out) |");
    L.push("| --- | --: | --: | --: | --: |");
    const d = (x: number | null, y: number | null) =>
      x === null || y === null ? "n/a" : `${x - y >= 0 ? "+" : ""}${Math.round((x - y) * 100)} pts`;
    for (const [a, b] of deltas) {
      const tokens =
        a.cost.meanInputTokens +
        a.cost.meanOutputTokens -
        (b.cost.meanInputTokens + b.cost.meanOutputTokens);
      L.push(
        `| ${a.model} | ${d(a.verdictAccuracy.rate, b.verdictAccuracy.rate)} | ${d(a.overallRecall.rate, b.overallRecall.rate)} | ${d(a.falsePositiveRate.rate, b.falsePositiveRate.rate)} | ${tokens >= 0 ? "+" : ""}${num(tokens)} |`,
      );
    }
    L.push("");
  }

  L.push("## Recall by failure type", "");
  L.push(`| Auditor | Model | ${FAILURE_TYPES.join(" | ")} |`);
  L.push(`| --- | --- | ${FAILURE_TYPES.map(() => "---").join(" | ")} |`);
  for (const g of groups)
    L.push(
      `| ${g.auditor} | ${g.model} | ${FAILURE_TYPES.map((t) => pct(g.recallByType[t])).join(" | ")} |`,
    );
  L.push("");

  for (const g of groups) {
    const predicted = [
      ...new Set(Object.values(g.confusion).flatMap((row) => Object.keys(row))),
    ].toSorted();
    if (predicted.length === 0) continue;
    L.push(
      `## Confusion: ${g.auditor}, ${g.model}`,
      "",
      "Rows: planted failure. Columns: failure labels the auditor raised on that trace (summed over repeats).",
      "",
    );
    L.push(
      `| Planted | ${predicted.join(" | ")} |`,
      `| --- | ${predicted.map(() => "--:").join(" | ")} |`,
    );
    for (const t of FAILURE_TYPES) {
      const row = g.confusion[t];
      if (row) L.push(`| ${t} | ${predicted.map((p) => row[p] ?? 0).join(" | ")} |`);
    }
    L.push("");
  }

  L.push("## Cases", "");
  L.push(
    "| Trace | Auditor | Model | Repeat | Expected | Predicted | Planted | Detected | Labels raised | Tokens | Error |",
  );
  L.push("| --- | --- | --- | --: | --- | --- | --- | --- | --- | --: | --- |");
  for (const r of results) {
    L.push(
      `| ${r.traceId} | ${r.auditor} | ${r.model} | ${r.repeat} | ${r.expected} | ${r.predicted}${r.correct ? "" : " (x)"} | ${r.failures.map((f) => f.type).join(", ") || "-"} | ${r.failures.map((f) => (f.detected ? "yes" : "no")).join(", ") || "-"} | ${r.predictedFailureLabels.join(", ") || "-"} | ${r.usage.inputTokens + r.usage.outputTokens} | ${r.error ? r.error.replace(/\|/g, "/").slice(0, 80) : ""} |`,
    );
  }
  L.push("");
  return L.join("\n");
}

export function writeRunReport(
  dir: string,
  meta: RunMeta,
  groups: GroupMetrics[],
  results: CaseResult[],
): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "metrics.json"),
    `${JSON.stringify({ meta, groups, results }, null, 2)}\n`,
  );
  writeFileSync(join(dir, "metrics.md"), `${renderMetricsMarkdown(meta, groups, results)}\n`);
}
