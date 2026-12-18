# Week 11: failure-mode report

Run: 2026-12-18, Groq free tier. 15 acceptance cases (5 clean, 10 with one planted failure each), 1 repeat, split 5/5/5 across `openai/gpt-oss-120b`, `openai/gpt-oss-20b` and `qwen/qwen3.8-27b`. On each case, the agent and the baseline ran on the same model. Full tables: `data/runs/2026-12-18T00-43-12-773Z-merged/metrics.md`.

## Results

| | Agent (paged memory) | Baseline (one call) |
| --- | --: | --: |
| Verdict accuracy | 12/15 | 15/15 |
| Recall of planted failure type | 7/10 | 9/10 |
| False positives on clean traces | 1/5 | 0/5 |
| Crashed (Groq per-request token cap) | 2 | 0 |
| Mean tokens per audit | 13,700 | 1,700 |
| Mean LLM calls per audit | 7.9 | 1.2 |
| Mean seconds per audit | 67 | 11 |

**H1 is not supported.** On these cases the baseline matched or beat the agent on every measure, at about one eighth of the tokens. With 1 repeat and 5 cases per model, small differences are noise. A gap this consistent is not.

**Why the baseline wins here:** the acceptance traces are 1 to 3 steps long, so the whole trace fits easily in one prompt. The agent's design (plan, fetch steps on demand, memory) pays off only when a trace is too long to read at once. That is the week-10 H2 test, which has not been run yet.

## Recall by planted failure type (pooled)

| Type | Agent | Baseline | Agent misses |
| --- | --: | --: | --- |
| contradicted | 2/2 | 2/2 | |
| unsupported | 1/2 | 2/2 | qwen crashed (token cap) |
| fabricated_result | 1/2 | 1/2 | qwen crashed. The 120b agent caught one by re-running the calculator; the qwen baseline failed the trace but labelled it unsupported |
| ignored_error | 1/1 | 1/1 | |
| wrong_args | 1/2 | 2/2 | 20b: right verdict, but labelled it unsupported and skipped_required_step instead of wrong_args |
| skipped_required_step | 1/1 | 1/1 | |

Every agent verdict on a failing trace that did not crash was correct (`fail`). The misses are crashes and wrong labels, not traces passed by mistake.

## Where the agent fails, by cause

1. **Planning miss: computations listed as required actions.**
   - The planner wrote "aggregate refunded orders per product" as a required action. The subject did the count in its reasoning, with no tool step, so the executor reported `skipped_required_step`.
   - This caused the only false positive (t02 on 120b) and extra wrong labels on t01 and t14.
   - Fix: required actions should cover lookups only, with arithmetic checked through claims.
2. **Tool gap: truncated results.**
   - The December `get_orders` result is longer than 1,500 characters, so `get_step` cut it off.
   - On t14, the agent then called a correct total "contradicted" because it could not see every order.
   - `compare_values` reads the full result, but the model did not use it there.
   - Fix: let `get_step` page through long results, and tell the agent to use `compare_values` for numbers.
3. **Label confusion.**
   - A query for the wrong month (t01) was labelled `unsupported` and `skipped_required_step`. The verdict was right, but the failure type was wrong.
   - Fix: say in the executor prompt that "queried the wrong period or id" is `wrong_args`.
4. **Infrastructure: per-request token cap.**
   - Two qwen audits failed with "429 Request too large". Groq's free tier limits one request to 8,000 tokens, and the conversation for one item grew past that.
   - Fix: cap each request in the executor by dropping the oldest tool results for the current item.
5. **`rerun_tool` underused.** `gpt-oss-20b` relied on `get_step` and skipped re-runs, even though the prompt asks for them. Only 120b used `rerun_tool`, which is how it caught the fabrication.

The memory component did not cause any miss. It cannot be judged on 1 to 3 step traces.

## Limits of this run
- 1 repeat, so the spread across repeats is unknown.
- Each model saw different cases, so the per-model numbers cover 5 cases each.
- Free tier: 100 requests a day per model.
- Injected failures are cleaner than real ones. For example, the added "unsupported" sentences are about topics the trace never touches.

## Fixes applied after this run (same day; this week-11 run used the old code)
1. Planner prompt: required actions are lookups only, so counting and ranking are checked through claims.
2. `get_step` pages long results (`offset`, `nextOffset`). The executor prompt sends every number through `compare_values`, which reads the full result.
3. Executor prompt: a query for the wrong period or id is `wrong_args`.
4. Each request is capped (`MAX_REQUEST_TOKENS`, default 6,000) by dropping the oldest tool results. The baseline shrinks each step's result until it fits the same cap.
5. A claim can be recorded as `supported` only after `rerun_tool` on one of its evidence steps (enforced in code).
6. Found during the week-10 run: when the model calls a tool by a garbled name, Groq answers "400 tool call validation failed". That is now a recoverable bad call in the auditor and the subject agent, not a crash.
7. `aggregate_step`: deterministic count, filter, group-by and sum over a step's JSON result, for counting and "most/highest" claims.
8. Injector bug: `wrong_args` could change a filler step the answer never used, which labels a correct trace as failing. It now only changes steps the answer or task depends on. The week-11 acceptance set was not affected (checked: it regenerates byte for byte).

## What to extend next (feeds Capstone 1 and week 17)
1. Run H2 (`pnpm exp:w10`) on the long set, adding a baseline arm. If the agent beats the baseline anywhere, it will be on 40+ step traces.
2. Fixes 1 to 4 above, then re-run this set with 3 repeats on one model.
3. Make `compare_values` and `rerun_tool` mandatory before any `supported` finding, so the decision rests on deterministic checks, not the model's reading.
4. Add real failures from LLM subject traces (`pnpm ta eval:subject`) next to the injected ones.
