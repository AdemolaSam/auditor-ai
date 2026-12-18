# Trace Auditor: Fellowship Roadmap, Weeks 1 to 48

Flow Research, Applied AI Engineering Fellowship. Prepared by Ade.

## Summary

I joined the fellowship late, so this roadmap covers weeks 1 to 11 in full and lays out the path to week 48. It is built around one project, the **Trace Auditor**. Each foundations lab from weeks 1 to 8 still produces the output the guide asks for, but each one also becomes part of the auditor instead of being a standalone exercise. Weeks 9 to 11 turn that into a working multi-step agent with an eval report. After that, the same codebase carries the Track B exposure, the capstone and the deep dive.

**The Trace Auditor:** an LLM agent that reads the execution trace of another agent after it has run. It decides, claim by claim and step by step, whether the work is grounded in evidence, and returns `pass`, `fail` or `escalate` with cited steps. Its scope is groundedness, step coverage, and unsupported or fabricated claims. Permissions and side effects are left to deterministic checks.

**Why this project:** the guide names "verifiable agent work evaluation harnesses: building the automated checks that catch weak agent-submitted work before it reaches a human reviewer" as a current team focus. The auditor is a small, testable version of that check, so it can lead into a week-25 proposal that builds on the team's work rather than starting over.

**Hypotheses (set in week 4, tested in weeks 10 and 11):**
- **H1:** on the same cases and model, the agentic auditor has higher recall of planted failures than a single-call baseline grader, at no higher false positive rate.
- **H2:** on traces of 40+ steps, paged memory keeps recall within the spread across repeats while using fewer tokens than a growing message list.

**Stack:** TypeScript, pnpm workspaces, Zod, vitest and the `openai` SDK against any OpenAI-compatible endpoint, which is the same toolchain as Flow Research's Garden repo. There are no agent frameworks: the loops are hand-written so the mechanics get learned. `CLAUDE.md` is the developer guide.

## Program at a glance

| Weeks | Guide phase / stage | This project | Exit artefact |
|:-:|---|---|---|
| 1-4 | Phase 1: Foundations | Tokeniser and few-shot studies, the first ReAct loop, the eval protocol | Reading and reproduction log, eval-protocol memo, single-tool agent demo |
| 5-8 | Phase 2: Applied Foundation | Prompt study for claim extraction, tool calling plus MCP, RAG over tickets and policies, first eval set | Prompt and tool system plus a RAG pipeline, each with a first-pass eval |
| 9-11 | Phase 3: Track A Exposure | The Trace Auditor: planner, executor, memory, verdict, eval harness, baseline | Working multi-step auditor plus an eval and failure-mode report |
| 12-14 | Phase 4: Track B Exposure | Evidence retrieval in the same repo: dense, hybrid and reranked search over trace steps | Working retrieval system plus a benchmarked eval report |
| 15-16 | Capstone 1 | Extend one gap from the week 11 and 14 reports | One complete research loop, written up and presented |
| 17-21 | Stage 1: Track Deep-Dive | Track A expected: MCP, regression harness, adversarial traces, escalation, reputation | Hardened, evaluated auditor |
| 22-26 | Stage 2: Toolkit and Proposal | CI, observability, security, cost model, team playbook, proposal | Defended research proposal |
| 27-48 | Stages 3-7 | Core build, mid-course review, hardening, on-call simulation, write-up and defence | Technical write-up for the team's research record |

The reading and reproduction habit runs through all 48 weeks: there is one entry per week in `docs/reading-log.md`.

## Part 1: weeks 1 to 11 (presented now)

Status values: Not started, In progress, Done.

### Phase 1: Foundations (weeks 1 to 4)

| Wk | Topic | Anchor reading | Guide lab | In this project | Status |
|:-:|---|---|---|---|---|
| 1 | Transformer mechanics | Attention Is All You Need (Vaswani et al., 2017) | Probe tokeniser edge cases and next-token distributions | `experiments/w01-tokeniser`: how numbers, currency, dates and IDs tokenise, plus top-k logprobs. The result sets the rules for how the auditor compares claimed values with tool results. | Not started |
| 2 | Context, sampling, in-context learning | Language Models are Few-Shot Learners (Brown et al., 2020) | Vary few-shot count, order and format; document what moves quality | `experiments/w02-fewshot`, run on claim extraction (the auditor planner's job) against a gold claim set, across temperature with 3 repeats | Not started |
| 3 | Reasoning and tool-use foundations | ReAct (Yao et al., 2022) | Hand-implement a minimal single-tool ReAct loop | Subject agent v0: a hand-coded single-tool loop over a seeded company dataset that writes a JSON trace. These traces later become the auditor's input. | Not started |
| 4 | Research methodology | AI Agents That Matter (Kapoor et al., 2025) | Design an eval protocol on paper with success and failure criteria | `docs/w04-eval-protocol.md`: H1 and H2, metrics, pass and fail criteria, confounds, small-sample limits, the baseline definition, cost reporting | Not started |

**Phase 1 deliverable:** reading log for weeks 1 to 4, the eval-protocol memo, and the week-3 agent demo trace.

### Phase 2: Applied Foundation (weeks 5 to 8)

| Wk | Topic | Anchor reading | Guide lab | In this project | Status |
|:-:|---|---|---|---|---|
| 5 | Systematic prompt engineering | Chain-of-Thought Prompting (Wei et al., 2022); Towards Understanding Chain-of-Thought Prompting (Wang et al., 2023) | Prompt library for a fixed task, 3+ strategies, documented deltas | `experiments/w05-prompts`: zero-shot, few-shot, CoT and structured prompts for claim extraction. The winner becomes the auditor's planner prompt. | Not started |
| 6 | Structured outputs, tool calling, MCP | Toolformer (Schick et al., 2023); MCP specification (Anthropic, 2024) | Two-tool pipeline with schema validation and malformed-output handling, then the same tools behind an MCP server, comparing the integration effort | A hand-coded tool registry (Zod-validated dispatch, shared later by the auditor), subject agent v1 with two tools and recovery from bad tool calls, a subject MCP server, and `docs/w06-mcp-comparison.md` | Not started |
| 7 | RAG basics | Retrieval-Augmented Generation (Lewis et al., 2020) | Minimal RAG pipeline over a small document set | Hand-coded RAG over support tickets and policy docs (chunk, embed, cosine top-k, source ids), exposed as `search_tickets` and `search_policies` | Not started |
| 8 | Evaluation mindset | Your AI Product Needs Evals (Husain, 2024) | 10 to 15 case eval set for the week 5 to 7 systems | 15 subject tasks with known answers, `eval:subject` scoring, and `docs/w08-eval-baseline.md` covering subject accuracy and claim-extraction scores | Not started |

**Phase 2 deliverable:** a working prompt and tool system (direct and over MCP) plus a RAG pipeline, each with a first-pass eval. Phases 3 and 4 build on these.

### Phase 3: Track A Exposure, Agentic Systems and Evaluation (weeks 9 to 11)

| Wk | Topic | Anchor reading | Guide lab | In this project | Status |
|:-:|---|---|---|---|---|
| 9 | Agent architecture patterns | Tree of Thoughts (Yao et al., 2023) | Extend the week-3 loop into a multi-step, multi-tool agent on a harder task | Subject agent v2 (multi-step, all tools), plus the auditor: a planner that splits the answer into atomic claims mapped to steps, a ReAct executor with 6 deterministic tools (`get_step`, `search_trace`, `compare_values`, `rerun_tool`, ...), and verdict rules. Optional ToT experiment: a linear plan against alternative candidate steps with backtracking. | Not started |
| 10 | Context and memory management | MemGPT (Packer et al., 2023) | Add memory so the agent holds up on a longer task | Working memory, compressed summaries, and raw steps fetched only by index, so the full trace never enters the prompt. Tests H2 on 40+ step traces with memory off and on. | Not started |
| 11 | Agent evaluation and failure analysis | Holistic Agent Leaderboard (Kapoor et al., 2025) | Evaluate on 10 to 15 cases and write a failure-mode report | Failure injector (6 planted failure types with labels), scorer and metrics. 15 cases × 3 repeats, auditor against the single-call baseline, with cost against accuracy. Tests H1. `docs/failure-mode-report.md`. | Not started |

**Phase 3 deliverable:** a working multi-step agent plus a small eval report. This is the evidence for the Track A choice at week 17.

**Metrics:** verdict accuracy, recall per failure type, localisation accuracy (did it cite the planted step), false positive rate on clean traces, escalation rate, cost per audit, the difference from the baseline, and cost against accuracy per model. With 15 cases, results are reported as counts with the spread across repeats.

**Planted failure types:** contradicted claim, unsupported claim, fabricated tool result, ignored tool error, wrong tool arguments, skipped required step.

### Week-11 demo

Generate subject traces, audit one clean trace and one with a planted failure live, then open the metrics report and the failure-mode report. The exact commands are in `docs/demo.md`.

### Catch-up sequencing and what gets cut

The order is weeks 1, 2 and 4 first, then 3, 6, 7 and 8 (with 5 alongside), then 9, 10 and 11. If time runs short, cut in this order: the week-9 ToT experiment, the 45-case stretch set, the second model. The baseline, the reading log and the failure-mode report are never cut.

## Part 2: weeks 12 to 16 (outline)

### Phase 4: Track B Exposure, Search and Retrieval (weeks 12 to 14)

This is built in the same repo as `packages/retrieval`. The retrieval target is the auditor's own evidence lookup: given a claim, find the trace steps that support it. The planted-failure labels already record the relevant steps, so they double as relevance judgments without extra labelling.

| Wk | Topic | Anchor reading | In this project |
|:-:|---|---|---|
| 12 | Embeddings and vector search | Dense Passage Retrieval (Karpukhin et al., 2020) | Dense semantic search over trace steps and tickets, so `search_trace` gains a `semantic` mode |
| 13 | Hybrid search and reranking | ColBERT (Khattab and Zaharia, 2020) | BM25 plus dense hybrid search with reranking (`hybrid` mode), compared before and after |
| 14 | Retrieval evaluation | BEIR (Thakur et al., 2021) | A benchmark of 15 to 20 queries (precision and recall at k), plus a check of whether auditor localisation improves |

**Phase 4 deliverable:** a working retrieval system plus a benchmarked eval report, which is the evidence for a Track B choice.

### Capstone 1 (weeks 15 to 16)

- **Week 15:** pick a gap from the week-11 failure-mode report or the week-14 benchmark, pose a small question, and build the extension. A likely question: does hybrid evidence retrieval improve localisation and recall on long traces where the planner guessed the wrong candidate steps?
- **Week 16:** evaluate it, write up the full loop (question, build, evaluation, write-up) and present it.

## Part 3: weeks 17 to 48 (direction)

### Stage 1: Track Deep-Dive (weeks 17 to 21)

The track is chosen at week 17 based on the week 11 and week 14 reports. Track A is the expected choice, because the auditor is an agentic evaluation system.

**Track A (expected):**

| Wk | Guide topic | Anchor reading | In this project |
|:-:|---|---|---|
| 17 | Tool use and multi-tool orchestration over MCP | Gorilla (Patil et al., 2023); MCP spec; Building Effective Agents; How to Read a Paper | Serve the auditor's tools over MCP using the week-6 registry and orchestrate 3+ tools, with structured error handling |
| 18 | Eval harness design | Holistic Agent Leaderboard | Turn the week-11 eval into a regression suite that runs in CI, and keep growing the case set |
| 19 | Failure modes and behaviour steering | Agentic Misalignment (Lynch et al., 2025) | Adversarial traces, including prompt injection hidden in tool results the auditor reads; add guardrails and measure again |
| 20 | Human-agent hand-off and escalation | From Surveillance to Signalling (Gomez, 2025) | An escalation policy tuned on confidence thresholds, routing to human review, with the precision and recall of escalations measured |
| 21 | Reputation signal experiment | none | Aggregate audit outcomes per subject agent (several models and prompts) into a reputation score and check whether it predicts future failures |

**Track B (alternative):**
- Week 17: multi-hop evidence retrieval (Self-RAG).
- Week 18: a provenance graph linking claims, steps and sources (GraphRAG).
- Week 19: index profiling and HNSW tuning.
- Week 20: permission-aware retrieval.
- Week 21: a benchmark of 20+ queries.

### Stage 2: Toolkit and Research Proposal (weeks 22 to 26)

- **Week 22:** tests, CI/CD and observability, applied as a hardening pass on the Stage 1 auditor.
- **Week 23:** auth basics, PII handling in traces, containerisation, a cost and latency model (including model choice), and agent security. That covers prompt injection through tool output and the risks of MCP servers from third parties.
- **Week 24:** turning requirements into a spec, and a reusable playbook plus a CLI so teammates can audit their own agents' traces.
- **Week 25:** the research proposal. The current direction is a calibrated trace grader for agent work that can be checked: a grader whose confidence matches its real error rate, so escalation can be trusted. Whether to target Garden's eval suite will be confirmed with the mentor first. Readings for this week: You and Your Research (Hamming), and the design doc library.
- **Week 26:** design review with the panel, then revision.

### Stages 3 to 7 (weeks 27 to 48)

| Weeks | Stage | Plan |
|:-:|---|---|
| 27-30 | Core build: infrastructure | Set up whatever harness, data and adapters the proposal needs (for example, trace adapters for OpenTelemetry GenAI spans or Garden exports). The harness comes before testing hypotheses. |
| 31-34 | Core build: first results | Run the core experiments. Results that are wrong or inconclusive at this point are expected. |
| 35-38 | Core build: iteration | Refine the hypothesis, run again, and start the write-up structure early |
| 39-40 | Mid-course review | Present to the panel and decide to continue, narrow or pivot, keeping the infrastructure already built |
| 41-44 | Hardening | Adversarial and edge-case inputs, a larger regression suite, full observability, alerting and a runbook. Readings: Husain's evals post and field guide. |
| 45-46 | Review-load simulation | On call for the auditor while an ambiguous or adversarial submission is injected; diagnose, mitigate and communicate, then write a postmortem |
| 47-48 | Write-up and defence | Technical write-up for the team's research record (reading: Research Debt), then the final defence and a review of fit with team roles |

## Repo pointers

- `CLAUDE.md`: developer guide (architecture, data contracts, build plan by week, who builds what)
- `docs/reading-log.md`: the weekly reading and reproduction log
- `docs/`: the eval protocol, MCP comparison, eval baseline, failure-mode report, demo script
- `data/runs/<timestamp>/metrics.md`: eval results
