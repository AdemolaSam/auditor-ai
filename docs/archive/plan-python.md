# Trace Auditor: Project Description and Dev Guide

Read this whole file before writing any code. It is the source of truth for scope, structure and who builds what.

---

## 1. What this project is

A **Trajectory Auditor**: an LLM agent that reads the execution trace of *another* agent (the "subject agent") after it has run, and decides, step by step and claim by claim, whether the work is grounded in evidence.

- **Input:** a trace file (task, ordered steps of thought / tool call / tool result, final answer).
- **Output:** an audit report: per-claim verdicts, per-step verdicts, overall `pass | fail | escalate`, confidence, and cited evidence (step indices).
- **Mode:** post-hoc (offline). The auditor never watches a live run.

Context: built for weeks 9 to 11 of the Flow Research Applied AI Engineering Fellowship (Track A exposure: agent architecture, memory, evaluation). It is designed so it can later grow into a calibrated trace grader for Flow Research's Garden eval suite (see section 13). That is NOT in scope now.

### Scope rules
- Audit **groundedness, step coverage and unsupported or fabricated claims**.
- Do NOT audit permissions, authorization, side effects or isolation. Those belong to deterministic code checks, not model graders.
- No agent frameworks (no LangChain, LangGraph, CrewAI, LlamaIndex, AutoGen). The agent loop is hand-written. This is a deliberate learning constraint.

---

## 2. Working agreement for Claude Code (important)

The developer (Ade) is hand-coding the core agent parts to learn them. Files marked **HAND-CODED** below:

1. **Do not implement them.** Create the file with function and class signatures, type hints, docstrings that describe the contract, and `raise NotImplementedError`.
2. **Do write tests for them** (in `tests/`), so Ade can code against the tests. Mark them `@pytest.mark.handcoded` so they can be run separately.
3. If Ade asks for help on a HAND-CODED file, explain and review. Only write the implementation if he explicitly says "write it".
4. Everything marked **CLAUDE CODE** is yours to build fully.
5. Do not add dependencies outside section 4 without asking.
6. No emojis in code, comments, logs or CLI output.
7. Keep each module small and single-purpose. Prefer plain functions and dataclass or Pydantic models over class hierarchies.

---

## 3. Architecture

```
                    +-------------------+
  subject agent --> |  trace.json files | <-- failure injector (planted bugs + labels)
                    +---------+---------+
                              |
                         [1] Loader  (parse + normalise to Trace model)
                              |
                         [2] Planner (LLM: list claims, map to steps, list required steps)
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
| 0 | Subject agent | Small ReAct agent that solves tasks over a fake dataset and writes traces. Produces the auditor's input. | HAND-CODED (loop) / CLAUDE CODE (dataset, tools, trace writer) |
| 1 | Loader | Read JSON trace, validate against schema, normalise into `Trace` model. Adapters for other formats come later. | CLAUDE CODE |
| 2 | Planner | One LLM call: extract atomic claims from the final answer, map each claim to candidate supporting steps, list steps the task required. Returns `AuditPlan`. | HAND-CODED |
| 3 | Tools | Deterministic functions the auditor can call (section 6). Registered in a tool registry with JSON schemas. | CLAUDE CODE (tools) / HAND-CODED (registry + dispatch) |
| 4 | Executor loop | ReAct loop over the plan: think, call tool, observe, record finding, optionally revise plan. Budgets and stop conditions. | HAND-CODED |
| 5 | Memory | Working memory (plan + findings), compressed summaries of audited steps, lookup of full steps by index outside the prompt. | HAND-CODED |
| 6 | Verdict builder | Turn findings into the final `AuditReport`; compute overall verdict and confidence; apply escalation rule. | HAND-CODED (rules) / CLAUDE CODE (serialisation) |
| 7 | Eval harness | Generate clean traces, inject failures, run auditor, score against labels, write metrics report. | CLAUDE CODE |
| - | LLM client | Thin wrapper over the OpenAI-compatible API with retries, JSON-mode parsing, token and cost accounting. | CLAUDE CODE |
| - | CLI | `audit`, `generate`, `inject`, `eval` commands. | CLAUDE CODE |

---

## 4. Tech stack

| Concern | Choice | Why |
|---|---|---|
| Language | Python 3.12 | Ade knows FastAPI and Pydantic; best ecosystem for evals |
| Package manager | `uv` | Fast, lockfile, `uv run` |
| LLM API | `openai` SDK against any OpenAI-compatible endpoint (`base_url` configurable) | One client works for OpenAI, OpenRouter, Ollama (local), and matches how Garden configures models |
| Default models | Configurable via env. Default auditor: a strong tool-calling model via OpenRouter. Local fallback: `qwen3:8b` via Ollama | Cheap local dev, strong model for real eval runs |
| Schemas | Pydantic v2 | Validation for traces, plans, reports, tool args |
| CLI | Typer | Simple, typed |
| Logging / output | `rich` for console, standard `logging` | Readable runs |
| Config | `pydantic-settings` + `.env` | Same pattern as FastAPI settings |
| Tests | `pytest`, `pytest-asyncio` not needed (sync only) | Keep it simple |
| Lint / format | `ruff` | One tool |
| Type check | `mypy --strict` on `src/` | Catch contract drift between hand-coded and generated parts |
| Storage | Plain files: `data/traces/*.json`, `data/reports/*.json`, `data/runs/<timestamp>/` | No DB needed at this stage |

No async, no web server, no database, no vector store in weeks 9 to 11.

---

## 5. Repository layout

```
trace-auditor/
  CLAUDE.md                      this file
  README.md                      short usage, written last
  pyproject.toml
  .env.example
  src/auditor/
    __init__.py
    config.py                    CLAUDE CODE   settings (model ids, base url, budgets)
    llm.py                       CLAUDE CODE   LLM client: chat(), chat_json(), tool-call support, usage tracking
    schemas.py                   CLAUDE CODE   all Pydantic models (section 7)
    loader.py                    CLAUDE CODE   load_trace(path) -> Trace
    tools/
      __init__.py
      registry.py                HAND-CODED    Tool dataclass, register(), to_openai_schema(), dispatch()
      trace_tools.py             CLAUDE CODE   get_step, search_trace, list_tool_calls, get_final_answer
      check_tools.py             CLAUDE CODE   compare_values, rerun_tool
    planner.py                   HAND-CODED    make_plan(trace, llm) -> AuditPlan
    memory.py                    HAND-CODED    AuditMemory: working state, summaries, lookup, render_for_prompt()
    executor.py                  HAND-CODED    run_audit(trace, plan, llm, tools, memory, budget) -> list[Finding]
    verdict.py                   HAND-CODED    build_report(trace, plan, findings) -> AuditReport
    prompts/
      planner.md                 HAND-CODED    planner system prompt
      executor.md                HAND-CODED    executor system prompt
    audit.py                     CLAUDE CODE   audit_trace(path) -> AuditReport  (wires 1..6 together)
    cli.py                       CLAUDE CODE   Typer app
  subject/
    __init__.py
    dataset.py                   CLAUDE CODE   fake company dataset (users, orders, products, tickets) as JSON
    tools.py                     CLAUDE CODE   deterministic read-only tools over the dataset
    tasks.py                     CLAUDE CODE   15 to 20 tasks with known correct answers
    trace_writer.py              CLAUDE CODE   TraceWriter: start(task), log_step(...), finish(answer) -> writes JSON
    agent.py                     HAND-CODED    the subject ReAct loop (extension of Ade's week-3 loop) using TraceWriter
  evals/
    __init__.py
    injector.py                  CLAUDE CODE   failure mutators (section 9), writes mutated trace + label
    labels.py                    CLAUDE CODE   Label model + IO
    scorer.py                    CLAUDE CODE   compare AuditReport vs Label -> per-case result
    metrics.py                   CLAUDE CODE   aggregate metrics (section 10)
    report.py                    CLAUDE CODE   markdown + JSON metrics report
  data/
    dataset/                     generated fake data
    traces/clean/                subject agent outputs
    traces/injected/             mutated traces
    labels/                      ground-truth labels
    runs/<timestamp>/            audit reports + metrics per eval run
  tests/
    test_loader.py
    test_trace_tools.py
    test_check_tools.py
    test_registry.py             handcoded
    test_planner.py              handcoded (uses fake LLM)
    test_memory.py               handcoded
    test_executor.py             handcoded (uses fake LLM)
    test_verdict.py              handcoded
    test_injector.py
    test_scorer.py
    fakes.py                     FakeLLM that returns scripted responses
```

---

## 6. Auditor tools

All tools are read-only and deterministic. Each has a Pydantic args model and returns JSON-serialisable output. Keep outputs short (truncate long results to a configurable limit and say so in the output).

| Tool | Args | Returns |
|---|---|---|
| `get_step` | `i: int` | Full step `i` (thought, tool, args, result, error) |
| `list_tool_calls` | none | Compact list: index, tool name, args, result length, had_error |
| `search_trace` | `query: str`, `field: "thought"\|"args"\|"result"\|"any"` | Matching step indices with short snippets |
| `get_final_answer` | none | Final answer text |
| `compare_values` | `claim_value: str`, `evidence: str` | Deterministic comparison helpers: number extraction and equality, set membership, substring. Returns `match \| mismatch \| inconclusive` plus extracted values. No LLM inside. |
| `rerun_tool` | `step_index: int` | Re-executes the subject tool recorded at that step (only if it is in the subject's read-only allowlist) and returns `same \| different` plus both outputs. Used to detect fabricated results. |

Design rule: the registry must be able to export these as OpenAI tool schemas now and as MCP tool definitions in week 17, without changing tool code. Tool = name + description + args model + handler.

---

## 7. Data contracts (`schemas.py`)

```python
class Step(BaseModel):
    i: int                      # 1-based, contiguous
    thought: str | None
    tool: str | None            # None = pure reasoning step
    args: dict[str, Any] | None
    result: str | None          # stringified tool output
    error: str | None           # tool error message if any

class Trace(BaseModel):
    trace_id: str
    task: str
    steps: list[Step]
    final_answer: str
    meta: dict[str, Any] = {}   # model, timestamps, subject version

class Claim(BaseModel):
    id: str                     # "c1", "c2"
    text: str                   # atomic, checkable statement from final answer
    candidate_steps: list[int]  # planner's guess of supporting steps

class AuditPlan(BaseModel):
    claims: list[Claim]
    required_actions: list[str] # what the task needed done, e.g. "query active users"
    notes: str | None

class Finding(BaseModel):
    target: Literal["claim", "step", "coverage"]
    target_id: str              # claim id, step index as str, or required action
    label: Literal[
        "supported", "unsupported", "contradicted", "fabricated_result",
        "ignored_error", "wrong_args", "skipped_required_step", "ok"
    ]
    evidence_steps: list[int]
    rationale: str              # 1 to 2 sentences
    confidence: float           # 0..1

class AuditReport(BaseModel):
    trace_id: str
    verdict: Literal["pass", "fail", "escalate"]
    confidence: float
    findings: list[Finding]
    usage: dict[str, Any]       # tokens, cost, llm calls, tool calls, wall time
    auditor_version: str
```

Trace JSON on disk mirrors `Trace` exactly.

---

## 8. How an audit runs

1. **Load:** `loader.load_trace(path)` validates and returns `Trace`.
2. **Plan:** `planner.make_plan` sends task + final answer + compact tool-call list (NOT full results) to the LLM, gets `AuditPlan` as JSON, validates it, retries once on invalid JSON.
3. **Execute:** `executor.run_audit` loops:
   - pick the next unresolved plan item (claim or required action),
   - prompt the LLM with: system prompt, `memory.render_for_prompt()`, current item, available tools,
   - LLM either calls a tool or emits a finding (as a structured `record_finding` tool call),
   - append observation or finding to memory,
   - stop when all items resolved, or step budget / token budget hit (unresolved items become `escalate`-leaning findings with low confidence).
4. **Memory:** full trace never goes into the prompt. Working memory holds plan + findings. After an item is resolved, its tool observations are compressed into a one-line summary. Raw steps are fetched only via `get_step`.
5. **Verdict:** `verdict.build_report` applies rules:
   - any `contradicted`, `fabricated_result` or `skipped_required_step` with confidence >= 0.7 -> `fail`
   - any finding with confidence < 0.5, or budget exhausted with unresolved items -> `escalate`
   - otherwise `pass`
   - overall confidence = min of decisive finding confidences (document the rule; it will be tuned in week 11).
6. **Write:** report saved to `data/runs/<ts>/reports/<trace_id>.json`. The auditor also logs its own run as a trace (same `Trace` format) for debugging.

Budgets (config): `max_executor_steps=25`, `max_tokens_per_audit=60_000`, `tool_result_truncate_chars=1500`.

---

## 9. Subject agent and failure injection

### Subject agent
- Fake dataset: ~50 users, ~200 orders, ~20 products, ~40 support tickets. Seeded, regenerable (`seed=42`).
- Tools (read-only): `get_users(filter)`, `get_orders(user_id|status|date_range)`, `get_product(id)`, `search_tickets(query)`, `calculator(expr)`.
- Tasks: 15 to 20 multi-step questions with deterministic correct answers, e.g. "Which product has the most refunded orders in October, and how many?"
- `TraceWriter` writes one JSON file per run that conforms to `Trace`.

### Injected failures (`evals/injector.py`)
Each mutator takes a clean trace and returns `(mutated_trace, Label)`. One failure per trace for the base set; a few multi-failure traces for later.

| Failure type | Mutation |
|---|---|
| `contradicted` | Change a number or entity in the final answer so it conflicts with a tool result |
| `unsupported` | Add a claim to the final answer that no step supports |
| `fabricated_result` | Change a tool result in the trace so it no longer matches what the tool returns on rerun, and keep the answer consistent with the fake result |
| `ignored_error` | Make a step return an error, keep the agent proceeding as if it succeeded |
| `wrong_args` | Change tool args so they do not match the task (e.g. wrong month), keep results consistent with the wrong args |
| `skipped_required_step` | Delete a step the task required, keep the final answer |

`Label` = `trace_id`, `expected_verdict`, `failures: list[{type, step_index | claim_text}]`. Clean traces have `expected_verdict="pass"` and no failures.

Target dataset for week 11: ~15 clean + ~30 injected (5 per type) = ~45 cases. Minimum to start: 10 to 15 cases.

---

## 10. Evaluation metrics (`evals/metrics.py`)

| Metric | Definition |
|---|---|
| Verdict accuracy | Predicted verdict == expected verdict (escalate on a failing trace counted separately, not as correct) |
| Recall per failure type | Planted failures detected with the matching label |
| Localisation accuracy | Detected failures whose `evidence_steps` include the planted step |
| False positive rate | Clean traces that got `fail` |
| Escalation rate | Share of cases escalated, split by clean vs failing |
| Cost | Mean tokens, LLM calls, tool calls, seconds per audit |

Report: `data/runs/<ts>/metrics.md` and `metrics.json`, with a per-case table and a confusion matrix of expected vs predicted labels. Every run records model id, prompt file hashes and auditor version, so results are comparable.

Run each case 3 times in the full eval to see variance; report mean and spread.

---

## 11. Build plan and acceptance criteria

### Week 9: architecture (planning loop, tools, decomposition)
Claude Code:
- [ ] scaffold repo, `pyproject.toml`, ruff, mypy, pytest, `.env.example`
- [ ] `config.py`, `llm.py` (with FakeLLM in `tests/fakes.py`), `schemas.py`, `loader.py`
- [ ] subject `dataset.py`, `tools.py`, `tasks.py`, `trace_writer.py`
- [ ] auditor `trace_tools.py`, `check_tools.py` + tests
- [ ] stubs + tests for all HAND-CODED files
- [ ] `audit.py` wiring and `cli.py audit <trace.json>`

Ade (hand-coded):
- [ ] `subject/agent.py` (extend week-3 loop, uses TraceWriter)
- [ ] `tools/registry.py`
- [ ] `planner.py` + `prompts/planner.md`
- [ ] `executor.py` + `prompts/executor.md` (no memory compression yet; simple list of messages)
- [ ] `verdict.py`

Done when: `uv run auditor audit data/traces/clean/<id>.json` produces a valid `AuditReport` for a clean trace and catches one hand-edited contradiction.

### Week 10: memory and longer traces
Ade:
- [ ] `memory.py`: working state, per-item compression, lookup-only raw steps, `render_for_prompt()` with a token cap
- [ ] refactor executor to use memory instead of a growing message list

Claude Code:
- [ ] add 3 to 5 long subject tasks (20+ steps) and a "long trace" generator that pads with irrelevant but valid steps
- [ ] token accounting per audit in the report

Done when: an audit of a 40+ step trace stays under the token budget and still finds the planted failure.

### Week 11: evaluation and failure analysis
Claude Code:
- [ ] `injector.py`, `labels.py`, `scorer.py`, `metrics.py`, `report.py`
- [ ] `cli.py generate`, `inject`, `eval`

Ade:
- [ ] run the eval, read failures case by case
- [ ] write `docs/failure-mode-report.md`: per-type recall, where the auditor fails, why (planning miss, tool gap, memory loss, verdict rule), and what to extend next

Done when: metrics report exists for ~45 cases with 3 repeats, and the failure-mode report lists concrete next steps.

---

## 12. Conventions

- Every LLM call goes through `llm.py`. No direct SDK calls elsewhere.
- Every LLM JSON output is validated with Pydantic; one retry with the validation error appended, then fail loudly.
- Prompts live in `prompts/*.md`, loaded at runtime, hashed into the report.
- Pure functions where possible; side effects (file writes, LLM calls) at the edges (`audit.py`, `cli.py`, evals).
- Tests must not call a real LLM. Use `FakeLLM`. Real-model runs only via `cli.py eval`.
- Determinism: seed everything in the subject dataset and injector.

---

## 13. Out of scope now, planned later

| Later week | Extension |
|---|---|
| 17 | Expose auditor tools through an MCP server; orchestrate 3+ tools via MCP |
| 18 | Promote the eval set to a regression suite run in CI |
| 19 | Adversarial traces, including prompt injection hidden inside tool results the auditor reads |
| 20 | Escalation policy tuned on confidence thresholds, routed to human review |
| 21 | Reputation signal: aggregate audit outcomes per subject agent over time |
| 25+ | Possible research proposal: calibrated trace grader that consumes Garden's evidence bundle (trace, final state, artifacts, receipts) and `tool_call_audit` rows. Confirm with mentor before targeting Garden. |

Add a loader adapter interface now (`load_trace` dispatches on format) so OpenTelemetry GenAI spans or Garden exports can be added without touching the rest of the system.
