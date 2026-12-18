# Week notes, weeks 1 to 11

Code for every week is built and tested offline (84 tests, fake LLM). Results come from running the commands below against a real model (Groq: copy `.env.example` to `.env` and add a key). Write the results in `docs/reading-log.md`.

Groq free tier, as of 2026-12-18: chat models on this account are `openai/gpt-oss-120b`, `openai/gpt-oss-20b` and `qwen/qwen3.8-27b`, each limited to 100 requests a day and 8,000 tokens a minute. One agent audit takes about 10 requests and 16k tokens, so on the free tier run 1 repeat, and split large runs across models with `pnpm ta merge-runs`.

## Week 1: transformer mechanics
- Built: `experiments/w01-tokeniser`. It splits probe strings into tokens (OpenAI encodings) and asks for next-token probabilities.
- Run: `cp experiments/w01-tokeniser/probes.example.json experiments/w01-tokeniser/probes.json`, add your probes and predictions, then `pnpm exp:w01`.
- Note: Groq and local Ollama 0.11 return no logprobs. The script says so. Use an OpenAI model through OpenRouter for that half.
- Look for: `1,234.50` and `1234.5` tokenise differently. That is why `compare_values` compares parsed numbers, not strings.

## Week 2: few-shot, order, format, temperature
- Built: `experiments/w02-fewshot`. The task is claim extraction (the planner's job). It is scored against a gold set of 12 answers and 32 claims (`experiments/shared/claim-set.ts`), matching claims by their key values.
- Run: `pnpm exp:w02 --k 0,1,3 --temps 0,0.7 --repeats 2`. The full grid is about 1,000 calls.
- Look for: whether example count matters more than order, and whether temperature 0.7 only adds spread.

## Week 3: ReAct loop
- Built: `packages/subject`.
  - Seeded dataset: 50 users, 200 orders, 20 products, 40 tickets, 6 policies.
  - Read-only tools.
  - `TraceWriter`.
  - `agent.ts`: a ReAct loop using native tool calls, where each tool call becomes one trace step.
- Agent v0 is the same loop with `get_orders` only: `pnpm ta generate --mode agent --toolset v0 --task t01`.
- Every task also has a reference script, so clean traces do not depend on a model: `pnpm ta generate --long` writes 18 out of 18 correct traces.

## Week 4: research methodology
- Written: `docs/w04-eval-protocol.md`, covering hypotheses H1 and H2, metrics, pass and fail criteria, confounds, and the baseline.

## Week 5: prompt engineering
- Built: `experiments/w05-prompts`, with four strategies: zero-shot, few-shot, chain-of-thought and structured. Each is a file in `prompts/`; add a file to add a strategy.
- Run: `pnpm exp:w05 --repeats 3`. Carry the winner's idea into `packages/auditor/src/prompts/planner.md`. The current planner already uses rules, one example and JSON output.

## Week 6: tool calling and MCP
- Built:
  - `packages/core/src/tools/registry.ts`: one tool definition gives an OpenAI schema, validated dispatch, and typed errors (`UNKNOWN_TOOL`, `INVALID_JSON`, `INVALID_ARGS`, `HANDLER_ERROR`).
  - Agent v1 (`--toolset v1`): turns bad tool calls into error messages the model can recover from, and stops after 3 errors in a row.
  - The same tools over MCP: `pnpm mcp:subject` (inspect with `npx @modelcontextprotocol/inspector pnpm mcp:subject`).
- Written: `docs/w06-mcp-comparison.md`.

## Week 7: RAG
- Built: `packages/subject/src/rag.ts`. It chunks by paragraph, embeds with a cache, and ranks by cosine similarity. It backs `search_tickets` and `search_policies`.
- The default embedder is `local-hash` (lexical, offline), because Groq has no embeddings. Real embeddings: set `EMBEDDING_BASE_URL` to Ollama and `EMBEDDING_MODEL=nomic-embed-text`.
- Tasks t09 to t13 need RAG. The test checks that the cracked-blender ticket ranks first.

## Week 8: eval mindset
- Built:
  - 15 tasks whose answers are computed from the data, plus 3 long tasks.
  - `scoreAnswer`: every number and name in the expected answer must appear in the agent's answer.
  - `pnpm ta eval:subject --toolset v2`, which writes `data/runs/<ts>-subject/subject-eval.md`.
- Fill in `docs/w08-eval-baseline.md` from that run.

## Week 9: agent architecture
- Built: `packages/auditor`.
  - The planner turns the final answer into claims, maps them to steps, and lists required actions.
  - Items are claims, required actions and errored steps.
  - The executor is a ReAct loop with 6 tools plus `record_finding`.
  - The verdict rules are in `verdict.ts`.
- Run: `pnpm ta audit data/cases/acceptance/traces/<id>.json`.
- The Tree of Thoughts experiment was skipped: it was first on the cut list.

## Week 10: memory and long traces
- Built: `memory.ts`. The prompt holds the plan, one-line summaries and the current item; raw steps are fetched only with `get_step`, and there is a token cap. The executor runs with memory on or off.
- Long cases: `pnpm ta inject --mix long`. This gives 10 cases: the long tasks plus traces padded to 40+ steps.
- H2 test: `pnpm exp:w10 --repeats 3` (`--arms off,on,baseline`, `--model`, `--limit`).
- Result (2026-12-18, 3 paired cases): memory did not save tokens, so H2 is not supported as built. On a long trace with a fabricated result, the agent caught it with `rerun_tool` and the baseline did not. See `experiments/w10-memory/results.md`.

## Week 11: evaluation and failure analysis
- Built: `packages/evals`.
  - The injector plants 6 failure types with labels.
  - The scorer and metrics cover accuracy, recall per type, localisation, false positives, escalation and cost.
  - The report adds a confusion matrix and the agent-minus-baseline difference.
  - `baseline.ts` is a single-call grader that goes through the same verdict rules.
- Run: `pnpm ta inject`, then `pnpm ta eval --repeats 3`. That is 15 cases x agent and baseline x 3 = 90 audits.
- Result: baseline 15/15 verdicts against the agent's 12/15, at 1/8 of the tokens; H1 not supported on short traces. See `docs/failure-mode-report.md`.
- Free-tier run used for the presentation: 1 repeat, the 15 cases split 5/5/5 across the three Groq models, agent and baseline on the same model per case, merged with `pnpm ta merge-runs`.
- Fill in `docs/failure-mode-report.md` from `data/runs/<ts>/metrics.md`.
