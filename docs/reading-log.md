# Reading and Reproduction Log

One entry per week. Keep each entry short: what the paper claims, the smallest experiment that tests that claim in this repo, what happened, and what it changed in the project.

Template:

```
## Week N: <topic>
Paper:
Claim tested:
Reproduction (setup, data, model, repeats):
Result (numbers with spread):
What surprised me:
What it changed in the project:
```

---

## Week 1: Transformer mechanics
Paper: Attention Is All You Need (Vaswani et al., 2017)
Claim tested:
Reproduction: `experiments/w01-tokeniser`
Result:
What surprised me:
What it changed in the project:

## Week 2: Context, sampling and in-context learning
Paper: Language Models are Few-Shot Learners (Brown et al., 2020)
Claim tested:
Reproduction: `experiments/w02-fewshot`
Result:
What surprised me:
What it changed in the project:

## Week 3: Reasoning and tool-use foundations
Paper: ReAct: Synergising Reasoning and Acting in Language Models (Yao et al., 2022)
Claim tested:
Reproduction: subject agent v0, reason+act vs act-only on 3 to 5 tasks
Result:
What surprised me:
What it changed in the project:

## Week 4: Research methodology for applied AI
Paper: AI Agents That Matter (Kapoor et al., 2025)
Claim tested:
Reproduction: applied in `docs/w04-eval-protocol.md`
Result:
What surprised me:
What it changed in the project:

## Week 5: Systematic prompt engineering
Papers: Chain-of-Thought Prompting (Wei et al., 2022); Towards Understanding Chain-of-Thought Prompting (Wang et al., 2023)
Claim tested:
Reproduction: `experiments/w05-prompts`
Result:
What surprised me:
What it changed in the project:

## Week 6: Structured outputs, tool calling and MCP
Papers: Toolformer (Schick et al., 2023); Model Context Protocol specification (Anthropic, 2024)
Claim tested:
Reproduction: subject agent v1, `mcp-server.ts`, `docs/w06-mcp-comparison.md`
Result:
What surprised me:
What it changed in the project:

## Week 7: Retrieval-augmented generation basics
Paper: Retrieval-Augmented Generation for Knowledge-Intensive NLP Tasks (Lewis et al., 2020)
Claim tested:
Reproduction: `rag.ts`, chunk size or k vs answer correctness on policy tasks
Result:
What surprised me:
What it changed in the project:

## Week 8: Evaluation mindset
Paper: Your AI Product Needs Evals (Husain, 2024)
Claim tested:
Reproduction: `eval:subject`, `docs/w08-eval-baseline.md`
Result:
What surprised me:
What it changed in the project:

## Week 9: Agent architecture patterns
Paper: Tree of Thoughts (Yao et al., 2023)
Claim tested:
Reproduction: `experiments/w09-tot` (optional)
Result:
What surprised me:
What it changed in the project:

## Week 10: Context and memory management
Paper: MemGPT: Towards LLMs as Operating Systems (Packer et al., 2023)
Claim tested: H2. MemGPT's idea that the model works from a small main context and pages in what it needs.
Reproduction: `pnpm exp:w10` on 40+ step traces with three arms per case (memory off, memory on, single-call baseline), on the Groq free tier. 3 valid paired cases, 1 repeat (`experiments/w10-memory/results.md`).
Result: memory on did not save tokens (15.0k against 9.6k, 37.7k against 30.0k, 18.4k against 16.7k) and got 2/3 verdicts against 3/3 with memory off. On a fabricated result, both agent arms caught it with rerun_tool and the baseline passed it.
What surprised me: paging is only worth it if what stays in context is small. My memory re-sends a 40-line step index for every item, which costs more than a growing conversation whose old tool results are dropped. Also, the model paged through 50 rows to check a count, which a group-by tool does in one call.
What it changed in the project: added aggregate_step; next, drop the step index from memory and measure again. The agent's clearest advantage is deterministic checks (re-run, aggregate) on traces too long to read whole.

## Week 11: Agent evaluation and failure analysis
Paper: Holistic Agent Leaderboard (Kapoor et al., 2025)
Claim tested: H1. Also HAL's point that accuracy must be reported next to cost.
Reproduction: `pnpm ta eval`, 15 cases (5 clean, 10 injected), 1 repeat, split across 3 Groq models with agent and baseline paired per case, merged with `pnpm ta merge-runs`.
Result: baseline 15/15 verdicts and 9/10 types detected; agent 12/15 and 7/10, using about 8x the tokens (13.7k against 1.7k per audit). H1 not supported on these short traces.
What surprised me: the cheap baseline was never worse. Two agent crashes came from Groq's per-request token cap, not from bad judgment. The only false positive came from the planner listing a computation as a required action.
What it changed in the project: run H2 on long traces with a baseline arm before claiming the agent adds value; restrict required actions to lookups; page long tool results; cap each request's tokens.
