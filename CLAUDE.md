# Trace Auditor: Project Description and Dev Guide

Read this whole file before writing any code. It is the source of truth for scope, structure, stack and who builds what.

---

## 1. What this project is

A **Trajectory Auditor**: an LLM agent that reads the execution trace of *another* agent (the "subject agent") after it has run, and decides, step by step and claim by claim, whether the work is grounded in evidence.

- **Input:** a trace file (task, ordered steps of thought / tool call / tool result, final answer).
- **Output:** an audit report: per-claim verdicts, per-step verdicts, overall `pass | fail | escalate`, confidence, and cited evidence (step indices).
- **Mode:** post-hoc (offline). The auditor never watches a live run.

Context: this is the single project for weeks 1 to 11 of the Flow Research Applied AI Engineering Fellowship. Ade joined late and is catching up on weeks 1 to 8 inside this repo. Each foundations lab (tokeniser probes, few-shot study, ReAct loop, eval protocol, prompt library, tool calling and MCP, RAG, first eval set) is built so that its output becomes part of the auditor. That leads into weeks 9 to 11 (Track A exposure: agent architecture, memory, evaluation). `ROADMAP.md` maps every fellowship week to an artefact in this repo and is the document Ade presents. This file is the dev guide.

It is written in TypeScript with the same toolchain as Flow Research's Garden monorepo (github.com/Flow-Research/garden) so it can later grow into a calibrated trace grader for Garden's eval suite (`packages/evals`). That integration is NOT in scope now (see `ROADMAP.md`).

### Scope rules
- Audit **groundedness, step coverage and unsupported or fabricated claims**.
- Do NOT audit permissions, authorization, side effects or isolation. Garden's eval design reserves those for deterministic code graders, not model graders.
- No agent frameworks (no LangChain.js, LangGraph, Vercel AI SDK agents, Mastra, CrewAI). The agent loop is hand-written. This is a deliberate learning constraint. The plain `openai` SDK is allowed.

---

## 2. Working agreement for Claude Code (important)

The developer (Ade) is hand-coding the core agent parts to learn them. For every file marked **HAND-CODED** below:

1. **Do not implement it.** Create the file with exported types, function signatures and JSDoc that describes the contract. Bodies throw `new Error("NOT_IMPLEMENTED: <fn name>")`.
2. **Do write tests for it** next to the file (`*.test.ts`), so Ade can code against them. Put them in a `describe("handcoded: ...")` block so they can be run with `vitest -t handcoded`.
3. If Ade asks for help on a HAND-CODED file, explain and review. Only write the implementation if he explicitly says "write it".
4. Everything marked **CLAUDE CODE** is yours to build fully, with tests.
3a. **2026-12-18:** Ade joined late and asked Claude Code to build weeks 1 to 11 in full, including the HAND-CODED files. They are implemented and tested. The HAND-CODED mark now means "Ade must be able to explain and change this file", so review them before the presentation. The rules above still apply to new work.
4a. Files marked **SHARED** are experiment runners under `experiments/`. Claude Code builds the runner, the I/O and the scoring. Ade designs the conditions (probe strings, examples, prompt variants), runs it, and writes the interpretation in `docs/reading-log.md`. Never write the interpretation for Ade.
4b. Files marked **ADE (doc)** are written by Ade. Claude Code may create an empty template with headings only, and may review on request.
5. Do not add dependencies outside section 4 without asking.
6. No emojis in code, comments, logs or CLI output.
7. Keep modules small and single-purpose. Prefer plain functions, Zod schemas and inferred types over class hierarchies. No decorators, no DI container.

---

## 3. Architecture

```
                    +-------------------+
  subject agent --> |  trace.json files | <-- failure injector (planted bugs + labels)
                    +---------+---------+
                              |
                         [1] Loader  (parse + normalise to Trace)
                              |
                         [2] Planner (LLM: list claims, map to steps, list required actions)
                              |
            +-----------------v------------------+
            | [4] Executor loop (ReAct)          |
            |     pick plan item -> call tool -> |<--> [3] Tools (deterministic)
            |     record finding -> next         |<--> [5] Memory (working / summary / lookup)
            +-----------------+------------------+
                              |
                         [6] Verdict builder
                              |
                         report.json
                              |
                         [7] Eval harness (score vs labels -> metrics report)
```

### Components

| # | Component | Responsibility | Owner |
|---|---|---|---|
| 0 | Subject agent | Small ReAct agent that solves tasks over a fake dataset and writes traces. Produces the auditor's input. Grows in three versions: v0 single tool (week 3), v1 two tools with validation (week 6), v2 multi-step multi-tool with RAG (week 9). | HAND-CODED (loop, RAG) / CLAUDE CODE (dataset, tools, tasks, trace writer) |
| 0a | Tool registry | Shared by subject and auditor: Tool type, register, export to OpenAI tool definitions, validated dispatch. Built in week 6. | HAND-CODED |
| 0b | Subject MCP server | Exposes the subject tools over MCP (stdio), reusing the registry (week 6). | HAND-CODED |
| 1 | Loader | Read JSON trace, validate with Zod, normalise into `Trace`. Format adapters plug in later. | CLAUDE CODE |
| 2 | Planner | One LLM call: extract atomic claims from the final answer, map each to candidate supporting steps, list actions the task required. Returns `AuditPlan`. | HAND-CODED |
| 3 | Tools | Deterministic functions the auditor can call (section 6), registered with Zod arg schemas in the shared registry (0a). | CLAUDE CODE (tool handlers) |
| 4 | Executor loop | ReAct loop over the plan: think, call tool, observe, record finding, optionally revise plan. Budgets and stop conditions. | HAND-CODED |
| 5 | Memory | Working memory (plan + findings), compressed summaries of resolved items, raw steps fetched by index only. | HAND-CODED |
| 6 | Verdict builder | Turn findings into `AuditReport`; overall verdict, confidence, escalation rule. | HAND-CODED |
| 7 | Eval harness | Generate clean traces, inject failures, run auditor or baseline, score against labels, write metrics. | CLAUDE CODE |
| 8 | Baseline grader | One LLM call with the whole trace in the prompt, returning an `AuditReport`. The comparison point the agentic auditor has to beat (week 4 protocol, week 11 eval). | CLAUDE CODE |
| - | LLM client | Thin wrapper over the OpenAI-compatible API: retries, JSON parsing with Zod, tool calling, embeddings, optional logprobs, usage and cost accounting. | CLAUDE CODE |
| - | CLI | `generate`, `audit`, `inject`, `eval`, `eval:subject` commands. | CLAUDE CODE |
| - | Experiments | Small runners for the weekly reading-and-reproduction habit (section 11). | SHARED |

---

## 4. Tech stack

Aligned with Garden's toolchain where it matters.

| Concern | Choice | Notes |
|---|---|---|
| Runtime | Node.js >= 22.19 | Same floor as Garden |
| Language | TypeScript 5.x, ESM only (`"type": "module"`) | |
| Package manager | pnpm 10.33.0 via corepack, pnpm workspaces | Same as Garden |
| Run TS directly | `tsx` | For CLI and scripts; no build step needed in dev |
| LLM API | `openai` npm SDK against any OpenAI-compatible endpoint (`baseURL` configurable) | Works with OpenRouter, OpenAI, and Ollama locally. Garden configures models the same way (`GARDEN_MODEL_BASE_URL`) |
| Default models | Env-configured. Real eval runs: a strong tool-calling model via OpenRouter. Local dev: `qwen3:8b` via Ollama | |
| Schemas / validation | `zod` 4.x | Garden pins 4.6.6. Use `z.toJSONSchema()` to produce tool schemas |
| Config | `zod` schema over `process.env`, loaded with Node's `--env-file=.env` | No dotenv dependency |
| CLI | `commander` | |
| Console output | `picocolors` | Keep it minimal |
| Tests | `vitest` 4.x | Same as Garden |
| Lint / format | `oxlint` + `oxfmt` | Same as Garden |
| Type check | `tsc --noEmit`, strict | Copy Garden's base tsconfig flags (section 12) |
| Storage | Plain JSON files under `data/` | No DB, no vector store in weeks 1 to 11 |
| Embeddings | `openai` SDK `embeddings.create` against the same configurable endpoint. Local: `nomic-embed-text` via Ollama | Vectors cached to `data/dataset/embeddings.json`; in-memory cosine similarity |
| MCP | `@modelcontextprotocol/sdk` | Week 6: subject tools behind a stdio MCP server. Week 17: auditor tools too |
| Tokeniser probes | `js-tiktoken` | Week 1 experiment only |

No web server, no frontend, no database.

---

## 5. Repository layout

pnpm workspace mirroring Garden's `packages/*` shape.

```
trace-auditor/
  CLAUDE.md                          this file
  README.md                          short usage, written last
  package.json                       root scripts, packageManager, engines
  pnpm-workspace.yaml                packages/*
  tsconfig.base.json
  .oxlintrc.json
  .env.example
  packages/
    core/                            @ta/core
      src/
        schemas.ts                   CLAUDE CODE   all Zod schemas + inferred types (section 7)
        config.ts                    CLAUDE CODE   env schema and loader
        llm.ts                       CLAUDE CODE   LlmClient: chat(), chatJson(schema), chatWithTools(), embed(), optional logprobs, usage tracking
        llm.fake.ts                  CLAUDE CODE   FakeLlm with scripted responses for tests
        tools/
          registry.ts                HAND-CODED    (wk 6) Tool type, createRegistry(), register(), toOpenAiTools(), dispatch() with Zod validation
        index.ts
    subject/                         @ta/subject
      src/
        dataset.ts                   CLAUDE CODE   seeded fake company data (users, orders, products, tickets, policy docs)
        tools.ts                     CLAUDE CODE   read-only tools over the dataset, Zod args, allowlist export
        rag.ts                       HAND-CODED    (wk 7) chunk, embed (cached), cosine top-k; backs search_tickets and search_policies
        tasks.ts                     CLAUDE CODE   15 to 20 tasks with known correct answers and required actions
        trace-writer.ts              CLAUDE CODE   TraceWriter: start(task), logStep(...), finish(answer) -> JSON file
        agent.ts                     HAND-CODED    subject ReAct loop: v0 single tool (wk 3), v1 two tools + validation (wk 6), v2 multi-step multi-tool (wk 9)
        mcp-server.ts                HAND-CODED    (wk 6) stdio MCP server exposing the subject tools via the registry
        index.ts
    auditor/                         @ta/auditor
      src/
        loader.ts                    CLAUDE CODE   loadTrace(path, format = "native") -> Trace
        baseline.ts                  CLAUDE CODE   (wk 11) gradeTraceOneShot(trace, llm) -> AuditReport, whole trace in one prompt
        tools/
          trace-tools.ts             CLAUDE CODE   getStep, listToolCalls, searchTrace, getFinalAnswer
          check-tools.ts             CLAUDE CODE   compareValues, rerunTool
        planner.ts                   HAND-CODED    makePlan(trace, llm) -> AuditPlan
        memory.ts                    HAND-CODED    createAuditMemory(): working state, summaries, lookup, renderForPrompt()
        executor.ts                  HAND-CODED    runAudit({ trace, plan, llm, registry, memory?, budget }) -> Finding[]; no memory = growing message list
        verdict.ts                   HAND-CODED    buildReport(trace, plan, findings, usage) -> AuditReport
        prompts/
          planner.md                 HAND-CODED    planner system prompt (promoted from the wk 5 prompt study)
          executor.md                HAND-CODED    executor system prompt
          baseline.md                CLAUDE CODE   baseline grader prompt; give it the same care as planner.md so the comparison is fair
        audit.ts                     CLAUDE CODE   auditTrace(path, deps) -> AuditReport (wires 1..6, writes auditor's own trace)
        index.ts
    evals/                           @ta/evals
      src/
        injector.ts                  CLAUDE CODE   failure mutators (section 9) -> { trace, label }
        labels.ts                    CLAUDE CODE   Label schema + IO
        scorer.ts                    CLAUDE CODE   compare AuditReport vs Label -> CaseResult
        metrics.ts                   CLAUDE CODE   aggregate metrics (section 10)
        report.ts                    CLAUDE CODE   metrics.md + metrics.json
        index.ts
    cli/                             @ta/cli
      src/
        main.ts                      CLAUDE CODE   commander app: generate, audit, inject, eval, eval:subject
  experiments/                       weekly reading-and-reproduction runners; each writes results.json + results.md
    shared/
      claim-set.ts                   CLAUDE CODE   12 sample final answers with gold atomic claims and key values (Ade reviews the gold labels)
      claim-score.ts                 CLAUDE CODE   deterministic claim-extraction scorer: a gold claim is covered if a predicted claim contains all its key values
    w01-tokeniser/run.ts             SHARED        tokenise probe strings (js-tiktoken) + top-k logprobs for probe prompts
    w02-fewshot/run.ts               SHARED        claim extraction over few-shot count x order x format x temperature, 3 repeats
    w05-prompts/run.ts               SHARED        compare prompt strategies in w05-prompts/prompts/*.md on the claim set
    w09-tot/run.ts                   SHARED        optional: linear plan vs plan with alternative candidate steps and backtracking
    w10-memory/run.ts                SHARED        same long traces audited with memory off (growing message list) vs on
  data/                              gitignored except .gitkeep
    dataset/                         `pnpm ta dataset`: fake data, policies/*.md, embeddings.json cache
    traces/clean/                    `pnpm ta generate --long`: scripted reference traces (all correct)
    traces/agent/                    `pnpm ta generate --mode agent`: LLM subject traces
    cases/<mix>/traces, labels/      `pnpm ta inject --mix acceptance|stretch|long`
    runs/<timestamp>/                reports + metrics per eval run
  docs/
    reading-log.md                   ADE (doc)     one entry per week: paper, claim, small reproduction, result, what changed
    w04-eval-protocol.md             ADE (doc)     hypotheses, metrics, success/failure criteria, confounds, baseline definition
    w06-mcp-comparison.md            ADE (doc)     direct tool calling vs the same tools behind MCP: integration effort
    w08-eval-baseline.md             ADE (doc)     first-pass eval of the subject agent and the planner prompt
    failure-mode-report.md           ADE (doc)     week 11
    demo.md                          CLAUDE CODE   exact commands for the week-11 presentation demo
    archive/plan-python.md           superseded Python version of this guide, kept for reference
  ROADMAP.md                         weeks 1 to 48 mapped to the fellowship guide; the document Ade presents
  notebooks/                         optional: Python/Jupyter for week-11 analysis over data/runs JSON
```

Tests live next to source (`foo.test.ts`, or one `<package>.test.ts` per package).

Files added during the weeks 1 to 11 build, not in the tree above:
- `core/src/util.ts`: seeded RNG, sha256, stable JSON, number extraction
- `subject/src/scripted.ts`: runs a task's reference script through the real tools, so clean traces need no model
- `subject/src/mcp-main.ts`: stdio entry for the MCP server (`pnpm mcp:subject`)
- `auditor/src/items.ts`: plan to audit items (claims, required actions, errored steps) and allowed labels
- `auditor/src/prompts.ts`: loads and hashes the prompt files
- `evals/src/run-eval.ts`: auditor x model x repeat x case runner with a concurrency pool
- `experiments/shared/claims.ts`, `w02-fewshot/examples.ts`, `w05-prompts/prompts/*.md`

### Commands
```
pnpm ta dataset | generate [--long] [--mode agent --toolset v0|v1|v2] | eval:subject
pnpm ta audit <trace.json> [--auditor baseline] [--no-memory]
pnpm ta inject [--mix acceptance|stretch|long] ; pnpm ta eval [--repeats 3] [--auditor agent,baseline]
pnpm exp:w01 | exp:w02 | exp:w05 | exp:w10 ; pnpm mcp:subject
pnpm test | typecheck | lint | format
```
`pnpm audit` is pnpm's own security audit, so the CLI lives under `pnpm ta`.

---

## 6. Auditor tools

All tools are read-only and deterministic. Each has a Zod args schema and returns a JSON-serialisable object. Truncate long outputs to `TOOL_RESULT_TRUNCATE_CHARS` and include `truncated: true`.

| Tool | Args | Returns |
|---|---|---|
| `get_step` | `{ i: number }` | Full step `i` (thought, tool, args, result, error) |
| `list_tool_calls` | `{}` | Compact list: index, tool, args, result length, hadError |
| `search_trace` | `{ query: string, field: "thought" \| "args" \| "result" \| "any" }` | Matching step indices with short snippets |
| `get_final_answer` | `{}` | Final answer text |
| `compare_values` | `{ claimValue: string, evidence: string }` | Deterministic helpers: number extraction and equality, set membership, substring. `{ outcome: "match" \| "mismatch" \| "inconclusive", extracted }`. No LLM inside. |
| `rerun_tool` | `{ stepIndex: number }` | Re-executes the subject tool recorded at that step, only if it is in `@ta/subject`'s read-only allowlist. `{ outcome: "same" \| "different" \| "not_allowed", recorded, fresh }`. Detects fabricated results. |

The executor also exposes one pseudo-tool, `record_finding`, whose args are the `Finding` schema. That is how the LLM emits a structured finding.

Design rule: a tool is `{ name, description, args: ZodSchema, handler }`. The shared registry (`@ta/core/tools/registry.ts`) turns it into OpenAI tool definitions (`z.toJSONSchema`) and MCP tool definitions without changing handlers. The subject tools are served over MCP from week 6. The auditor tools are served over MCP in week 17.

---

## 7. Data contracts (`packages/core/src/schemas.ts`)

```ts
import { z } from "zod";

export const Step = z.object({
  i: z.number().int().positive(),          // 1-based, contiguous
  thought: z.string().nullable(),
  tool: z.string().nullable(),             // null = pure reasoning step
  args: z.record(z.string(), z.unknown()).nullable(),
  result: z.string().nullable(),          // stringified tool output
  error: z.string().nullable(),
});

export const Trace = z.object({
  traceId: z.string(),
  task: z.string(),
  steps: z.array(Step),
  finalAnswer: z.string(),
  meta: z.record(z.string(), z.unknown()).default({}), // model, timestamps, subject version
});

export const Claim = z.object({
  id: z.string(),                          // "c1", "c2"
  text: z.string(),                        // atomic, checkable statement
  candidateSteps: z.array(z.number().int()),
});

export const AuditPlan = z.object({
  claims: z.array(Claim),
  requiredActions: z.array(z.string()),    // e.g. "query refunded orders for October"
  notes: z.string().nullable(),
});

export const FindingLabel = z.enum([
  "supported", "unsupported", "contradicted", "fabricated_result",
  "ignored_error", "wrong_args", "skipped_required_step", "ok",
]);

export const Finding = z.object({
  target: z.enum(["claim", "step", "coverage"]),
  targetId: z.string(),                    // claim id, step index as string, or required action
  label: FindingLabel,
  evidenceSteps: z.array(z.number().int()),
  rationale: z.string(),                   // 1 to 2 sentences
  confidence: z.number().min(0).max(1),
});

export const Usage = z.object({
  inputTokens: z.number(), outputTokens: z.number(),
  llmCalls: z.number(), toolCalls: z.number(),
  costUsd: z.number().nullable(), wallMs: z.number(),
});

export const AuditReport = z.object({
  traceId: z.string(),
  verdict: z.enum(["pass", "fail", "escalate"]),
  confidence: z.number().min(0).max(1),
  findings: z.array(Finding),
  usage: Usage,
  auditorVersion: z.string(),
  model: z.string(),
  promptHashes: z.record(z.string(), z.string()),
});

export type Step = z.infer<typeof Step>;
// ... export inferred types for every schema
```

Trace JSON on disk mirrors `Trace` exactly.

---

## 8. How an audit runs

1. **Load:** `loadTrace(path)` validates and returns `Trace`.
2. **Plan:** `makePlan` sends task + final answer + compact tool-call list (NOT full results) to the LLM, parses JSON with `AuditPlan`, retries once with the Zod error appended on failure.
3. **Execute:** `runAudit` loops:
   - pick the next unresolved plan item (claim or required action),
   - prompt the LLM with: system prompt, `memory.renderForPrompt()`, current item, available tools,
   - the LLM either calls a tool or calls `record_finding`,
   - append the observation or finding to memory,
   - stop when all items are resolved, or the step or token budget is hit (unresolved items become low-confidence findings that push towards `escalate`).
4. **Memory:** the full trace never goes into the prompt. Working memory holds plan + findings. When an item is resolved, its tool observations are compressed into a one-line summary. Raw steps are fetched only via `get_step`.
5. **Verdict:** `buildReport` applies these starting rules (tuned in week 11):
   - any failure label (`unsupported`, `contradicted`, `fabricated_result`, `ignored_error`, `wrong_args`, `skipped_required_step`) with confidence >= 0.7 -> `fail` (confidence = the strongest such finding)
   - else any weaker failure finding, any finding below 0.5, unresolved items, or no findings at all -> `escalate`
   - otherwise `pass` (confidence = the weakest finding)
   - Items are the plan's claims, its required actions (lookups only), and one item per step that errored (`items.ts`).
   - A claim can only be `supported` after `rerun_tool` on one of its evidence steps (enforced in `executor.ts`).
6. **Write:** report saved to `data/runs/<ts>/reports/<traceId>.json`. The auditor also writes its own run as a `Trace` (dogfooding, useful for debugging).

Budgets (env): `MAX_REQUEST_TOKENS=6000` (older tool results dropped to fit; the baseline shrinks results to fit), `MAX_EXECUTOR_STEPS=40`, `MAX_TOKENS_PER_AUDIT=60000`, `TOOL_RESULT_TRUNCATE_CHARS=1500`.

---

## 9. Subject agent and failure injection

### Subject agent (`@ta/subject`)
- Fake dataset: ~50 users, ~200 orders, ~20 products, ~40 support tickets. Seeded PRNG (seed 42), regenerable, written to `data/dataset/*.json`.
- Policy docs: 5 to 8 short markdown policies (refunds, shipping, escalation, warranty) under `data/dataset/policies/`, so some tasks need RAG.
- Tools (read-only): `get_users(filter)`, `get_orders({ userId?, status?, from?, to? })`, `get_product(id)`, `search_tickets(query)` and `search_policies(query)` (both RAG-backed from week 7, returning chunks with source ids), `calculator(expr)` (safe arithmetic parser, no `eval`).
- Tasks: 15 to 20 multi-step questions with deterministic correct answers, e.g. "Which product has the most refunded orders in October, and how many?" At least 3 tasks need a policy lookup. Each task stores its expected answer and the actions it requires.
- `TraceWriter` writes one JSON file per run that validates against `Trace`.

### Injected failures (`@ta/evals/injector.ts`)
Each mutator: `(trace: Trace, rng) => { trace: Trace; label: Label }`. One failure per trace for the base set; a few multi-failure traces later.

| Failure type | Mutation |
|---|---|
| `contradicted` | Change a number or entity in the final answer so it conflicts with a tool result |
| `unsupported` | Add a claim to the final answer that no step supports |
| `fabricated_result` | Change a tool result so it no longer matches a rerun; keep the answer consistent with the fake result |
| `ignored_error` | Make a step return an error; keep the agent proceeding as if it succeeded |
| `wrong_args` | Change tool args so they no longer match the task (e.g. wrong month); keep results consistent with the wrong args |
| `skipped_required_step` | Delete a step the task required; keep the final answer |

`Label = { traceId, expectedVerdict, failures: { type, stepIndex?, claimText? }[] }`. Clean traces: `expectedVerdict: "pass"`, no failures.

Acceptance set for week 11 (matches the guide's 10 to 15 cases): 15 cases, 5 clean + 10 injected, every failure type at least once. Stretch: ~15 clean + ~30 injected (5 per type), about 45 cases.

---

## 10. Evaluation metrics (`@ta/evals/metrics.ts`)

| Metric | Definition |
|---|---|
| Verdict accuracy | Predicted verdict == expected (escalate on a failing trace reported separately, not counted correct) |
| Recall per failure type | Planted failures detected with the matching label |
| Localisation accuracy | Detected failures whose `evidenceSteps` include the planted step |
| False positive rate | Clean traces that got `fail` |
| Escalation rate | Share escalated, split by clean vs failing |
| Cost | Mean tokens, LLM calls, tool calls, ms per audit |
| Baseline delta | Each metric above for the agentic auditor minus the single-call baseline, on the same cases and model |
| Cost vs accuracy | Verdict accuracy and recall against mean cost per audit, per auditor (agent, baseline) and per model. Report the frontier, not one number (AI Agents That Matter, HAL) |

With 15 cases, report counts next to percentages (e.g. "4/5"), and do not claim a difference smaller than the spread across repeats.

Output: `data/runs/<ts>/metrics.md` and `metrics.json`, with a per-case table and a confusion matrix of expected vs predicted labels. Every run records model id, prompt hashes and auditor version.

Full eval runs each case 3 times; report mean and spread. Concurrency limit configurable (default 3) to respect rate limits.

---

## 11. Build plan and acceptance criteria

Every week has three parts: what Claude Code builds, what Ade hand-codes or writes, and one `docs/reading-log.md` entry for the week's anchor paper (paper, claim, small reproduction, result, what it changed here). The reading log is never optional.

Build order for the late-join catch-up: weeks 1, 2 and 4 first (mostly experiments and a memo, and they need only `@ta/core`), then 3, 6, 7, 8 in order, with week 5 running alongside once the LLM client exists, then 9, 10, 11. If time runs short, cut in this order: the week-9 ToT experiment, the 45-case stretch, the second model. Never cut the baseline, the reading log or the failure-mode report.

### Phase 1: Foundations (weeks 1 to 4)

#### Week 1: transformer mechanics (Vaswani et al., 2017)
Claude Code:
- [x] scaffold workspace: root `package.json`, `pnpm-workspace.yaml`, `tsconfig.base.json`, oxlint, oxfmt, vitest config, `.env.example`, root scripts (`test`, `typecheck`, `lint`, `format`; `audit` and `eval` arrive with the CLI)
- [x] `@ta/core`: `schemas.ts`, `config.ts`, `llm.ts` (including `embed()` and an optional `logprobs` / `topLogprobs` request option), `llm.fake.ts`
- [x] `experiments/w01-tokeniser/run.ts` (SHARED): reads probe strings and probe prompts from a JSON file, tokenises with `js-tiktoken`, requests top-k logprobs, writes `results.json` + `results.md`. If the endpoint returns no logprobs, say so in the output and continue.

Ade:
- [ ] (Ade) choose the probes: numbers with separators and decimals, currency, dates in several formats, IDs like `ORD-00123`, near-duplicate entity names; predict, run, interpret
- [ ] reading log: what tokenisation implies for comparing values in claims against tool results

Done when: `results.md` exists and the reading-log entry states at least one concrete rule that `compare_values` must follow.

#### Week 2: context, sampling, in-context learning (Brown et al., 2020)
Claude Code:
- [x] `experiments/shared/claim-set.ts` and `claim-score.ts` (section 5)
- [x] `experiments/w02-fewshot/run.ts` (SHARED): claim extraction over few-shot count {0, 1, 3, 5} x order (2 permutations) x format (plain list, JSON) x temperature {0, 0.7}, 3 repeats

Ade:
- [ ] review and correct the gold claims in `claim-set.ts`
- [x] write the few-shot examples (`w02-fewshot/examples.ts`)
- [ ] run `pnpm exp:w02` and record which factors move the score and which only add variance

Done when: a table of deltas with spread across repeats is in the reading log.

#### Week 3: reasoning and tool-use foundations (ReAct, Yao et al., 2022)
Claude Code:
- [x] `@ta/subject`: `dataset.ts`, `tools.ts`, `trace-writer.ts`
- [x] CLI `generate --task <id>` (runs the subject agent and writes a trace)
- [x] stub + handcoded tests for `agent.ts` v0

Ade:
- [x] `subject/agent.ts` v0: minimal single-tool (`get_orders`) ReAct loop writing through `TraceWriter`, with a step cap
- [ ] reading log: reproduce ReAct's interleaving on one task, comparing act-only against reason+act on 3 to 5 tasks

Done when: `pnpm ta generate --task <id>` writes a trace that validates against `Trace`.

#### Week 4: research methodology (AI Agents That Matter, Kapoor et al., 2025)
Ade:
- [x] `docs/w04-eval-protocol.md`:
  - H1: on the same cases and model, the agentic auditor has higher recall of planted failures than the single-call baseline, at no higher false positive rate
  - H2: on 40+ step traces, paged memory keeps recall within the repeat spread of the no-memory run while using fewer tokens
  - metrics and how each is computed (section 10), success and failure criteria for each hypothesis, written before any result exists
  - confounds: model nondeterminism, injected failures that are trivially detectable (artefacts), prompts that leak the failure taxonomy, a single model family, the injector author also writing the auditor
  - what 15 cases can and cannot show; report counts and spread
  - the baseline definition and why it gets equal prompt effort
  - cost is reported next to every accuracy number

Claude Code: review the memo only if asked.

Done when: the memo exists and section 10 metrics match it. **Phase 1 deliverable:** reading log for weeks 1 to 4, the eval-protocol memo, and the week-3 agent demo trace.

### Phase 2: Applied foundation (weeks 5 to 8)

#### Week 5: systematic prompt engineering (Wei et al., 2022; Wang et al., 2023)
Claude Code:
- [x] `experiments/w05-prompts/run.ts` (SHARED): runs every `prompts/*.md` in that folder over the claim set with `claim-score.ts`, 3 repeats

Ade:
- [x] write at least 4 strategies: zero-shot, few-shot (best setting from week 2), chain-of-thought, structured JSON output
- [x] first draft of `packages/auditor/src/prompts/planner.md` (rules, one example, JSON)
- [ ] run `pnpm exp:w05`, document deltas, and fold the winner into `planner.md`

Done when: the comparison table and the promoted prompt exist.

#### Week 6: structured outputs, tool calling, MCP (Toolformer; MCP specification)
Claude Code:
- [x] complete `subject/tools.ts`: all tools with Zod args and the read-only allowlist export
- [x] stubs + handcoded tests for `registry.ts`, `agent.ts` v1 (malformed-output cases scripted with `FakeLlm`: invalid JSON args, unknown tool, schema failure, no tool and no answer), and `mcp-server.ts` (lists and calls tools over an in-memory transport)

Ade:
- [x] `core/tools/registry.ts`
- [x] `subject/agent.ts` v1: two tools (`get_orders`, `calculator`) through the registry; invalid calls become error observations the model can recover from, with a retry cap
- [x] `subject/mcp-server.ts`: the same tools over stdio MCP (tested with an in-memory client)
- [ ] connect from MCP Inspector: `npx @modelcontextprotocol/inspector pnpm mcp:subject`
- [x] `docs/w06-mcp-comparison.md`: effort, lines of glue, what MCP gave and what it cost

Done when: v1 passes its handcoded tests and an MCP client can list and call the subject tools.

#### Week 7: retrieval-augmented generation basics (Lewis et al., 2020)
Claude Code:
- [x] realistic ticket text and `data/dataset/policies/*.md` in `dataset.ts`
- [x] `search_tickets` and `search_policies` tool shells calling `rag.ts`; stub + handcoded tests for `rag.ts` with fake embeddings

Ade:
- [x] `subject/rag.ts`: chunking, embeddings through `llm.embed()` cached to `data/dataset/embeddings.json`, cosine top-k, results carry source ids
- [ ] reading log: one small comparison, e.g. chunk size or k against answer correctness on the policy tasks

Done when: a question answerable only from a policy doc is answered with the correct source id cited in the trace.

#### Week 8: evaluation mindset (Your AI Product Needs Evals, Husain, 2024)
Claude Code:
- [x] `subject/tasks.ts`: 15 tasks with expected answers and required actions, at least 3 needing a policy lookup
- [x] CLI `eval:subject`: runs the subject agent over the tasks and scores answers (numeric and entity match against expected)

Ade:
- [ ] run it, read every failure, and write `docs/w08-eval-baseline.md`: subject accuracy, the planner-prompt claim scores from week 5, and the top failure categories

Done when: the memo exists with numbers. **Phase 2 deliverable:** prompt system, tool system (direct and MCP) and RAG, each with a first-pass eval.

### Phase 3: Track A exposure (weeks 9 to 11)

#### Week 9: agent architecture (Tree of Thoughts, Yao et al., 2023)
Claude Code:
- [x] `@ta/auditor`: `loader.ts`, `tools/trace-tools.ts`, `tools/check-tools.ts`, `audit.ts`
- [x] stubs + handcoded tests for `planner.ts`, `executor.ts`, `verdict.ts`
- [x] CLI `audit <trace.json>`; CLI `generate` over all tasks
- [ ] `experiments/w09-tot/run.ts` (SHARED, optional; skipped for now, first on the cut list)

Ade:
- [x] `subject/agent.ts` v2: multi-step, multi-tool over all subject tools on the harder tasks
- [x] `auditor/planner.ts` + `prompts/planner.md`
- [x] `auditor/executor.ts` + `prompts/executor.md` (plain growing message list; no memory yet)
- [x] `auditor/verdict.ts`
- [ ] optional ToT experiment: the planner proposes alternative candidate steps per claim and the executor backtracks to the next alternative on `mismatch` or `inconclusive`; compare against the linear plan on the hand-edited cases

Done when: `pnpm ta audit data/traces/clean/<id>.json` produces a valid `AuditReport` for a clean trace and catches one hand-edited contradiction.

#### Week 10: memory and longer traces (MemGPT, Packer et al., 2023)
Ade:
- [x] `auditor/memory.ts`: working state, per-item compression, lookup-only raw steps, `renderForPrompt()` with a token cap
- [x] executor uses memory when given one; without it, keeps the growing message list (the comparison arm)

Claude Code:
- [x] 3 to 5 long subject tasks (20+ steps) and a long-trace generator that pads with irrelevant but valid steps
- [x] token accounting per audit in the report
- [x] `experiments/w10-memory/run.ts` (SHARED): the same long traces with memory off and on, 3 repeats

Done when: an audit of a 40+ step trace stays under the token budget and still finds the planted failure, and the memory-off vs memory-on result (recall, tokens) is in the reading log as a test of H2.

#### Week 11: evaluation and failure analysis (Holistic Agent Leaderboard, Kapoor et al., 2025)
Claude Code:
- [x] `@ta/evals`: `injector.ts`, `labels.ts`, `scorer.ts`, `metrics.ts`, `report.ts`
- [x] `auditor/baseline.ts` + `prompts/baseline.md`
- [x] CLI `inject`, `eval --auditor agent|baseline --model <id> --repeats 3`; report includes baseline delta and cost vs accuracy (section 10)
- [x] `docs/demo.md`: exact commands for the presentation (generate, audit one trace, eval, open metrics and the failure-mode report)

Ade:
- [ ] run agent and baseline on the 15-case set, 3 repeats, on the main model (second model if time allows)
- [ ] read failures case by case
- [ ] write `docs/failure-mode-report.md`: recall per type, where the auditor fails, why (planning miss, tool gap, memory loss, verdict rule), H1 outcome against the week-4 criteria, and what to extend next
- [ ] update the status column in `ROADMAP.md`

Done when: a metrics report exists for 15 cases x 3 repeats for both the agent and the baseline, and the failure-mode report states the H1 outcome and lists concrete next steps. Stretch: 45 cases, second model. **Phase 3 deliverable:** a working multi-step agent plus a small eval report.

---

## 12. Conventions

- Every LLM call goes through `LlmClient` in `@ta/core`. No direct SDK calls elsewhere.
- Every LLM JSON output is parsed with a Zod schema; on failure, retry once with the Zod error appended, then throw.
- Prompts live in `prompts/*.md`, read at runtime, SHA-256 hashed into the report.
- Pure functions where possible; side effects (file IO, LLM calls) at the edges (`audit.ts`, CLI, evals).
- Errors: throw typed `Error` subclasses with a `code` field; no silent catches.
- Tests never call a real LLM. Use `FakeLlm`. Real-model runs only through the CLI.
- Determinism: seeded PRNG in dataset and injector; no `Math.random()`.
- tsconfig strict flags (match Garden): `strict`, `noUncheckedIndexedAccess`, `noUnusedLocals`, `noUnusedParameters`, `noImplicitReturns`, `isolatedModules`, `module: ESNext`, `moduleResolution: bundler`, `target: ESNext`.
- Workspace imports via package names (`@ta/core`), not relative paths across packages.

---

## 13. After week 11

Out of scope for now. `ROADMAP.md` holds the plan for weeks 12 to 48: Track B exposure in this repo (`packages/retrieval`, dense, hybrid and reranked `search_trace`), Capstone 1, the track deep-dive (Track A expected, decided at week 17), toolkit, proposal, and the stages through week 48. Read it before planning work past week 11.

Two rules from it apply now:
- Keep `loadTrace(path, format)` dispatching on a format string from day one, so adapters for OpenTelemetry GenAI spans or Garden exports can be added without touching the rest of the system.
- Keep the registry free of transport details, so the auditor tools can be served over MCP in week 17 with no handler changes.
