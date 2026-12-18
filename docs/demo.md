# Week-11 demo

Setup, once:
- Copy `.env.example` to `.env` and add a Groq key.
- Run `pnpm install`.

```
pnpm ta generate --long          # 18 reference traces, all correct
pnpm ta inject                   # 15-case acceptance set (5 clean, 10 injected)
pnpm ta audit data/cases/acceptance/traces/t07.json                  # a clean trace: expect pass
pnpm ta audit data/cases/acceptance/traces/t07--contradicted.json    # planted contradiction: expect fail
pnpm ta eval --repeats 3         # agent and baseline, writes data/runs/<ts>/metrics.md
```

Then show `data/runs/<ts>/metrics.md` (summary, agent minus baseline, confusion matrix) and `docs/failure-mode-report.md`.

Optional extras:
- `pnpm ta generate --mode agent --task t12`: the LLM subject agent on a RAG task.
- `pnpm mcp:subject` with MCP Inspector: the subject tools over MCP.
