# Week 10: paged memory against one growing conversation, on 40+ step traces

Run 2026-12-18 on the Groq free tier, 1 repeat. The long cases are 41 to 43 steps (30k to 42k characters of tool results). Each case ran all three arms on one model. Run folders: `data/runs/*-w10-{off,on,baseline}`.

Fixes made during the run, so the arms did not all run identical code:
- Groq rejects a garbled tool name with an error, which used to crash the audit. It is now a recoverable bad call.
- The per-item limit went from 6 to 8 calls. The memory-on arm was re-run with both changes.
- `aggregate_step` was added after the t05 miss, and checked on t05 with qwen.

## Paired results (same model, same case, all three arms)

| Case (model) | Planted | Memory off | Memory on | Baseline |
| --- | --- | --- | --- | --- |
| t11-long (gpt-oss-20b) | clean | pass, 9.6k tokens | pass, 15.0k | pass, 5.5k |
| t05-long--contradicted (gpt-oss-20b) | contradicted | fail, wrong label, 30.0k | escalate: claim unresolved after 8 calls (paging through 50 users), 37.7k | fail, wrong label, 10.3k |
| t01-long--fabricated_result (qwen3.8-27b) | fabricated_result | **fail, caught by rerun_tool**, 16.7k | **fail, caught by rerun_tool**, 18.4k | **pass (missed)**, 5.4k |
| Verdicts right | | 3/3 | 2/3 | 2/3 |
| Planted type named | | 1/2 | 1/2 | 0/2 |

Fix check (memory on, qwen, unpaired): t05-long--contradicted with `aggregate_step` gives fail with `contradicted` (39.1k tokens). The counting claim is now checked by a deterministic group-by, not by paging.

Excluded:
- t10-long--wrong_args: the injector changed an irrelevant filler step, so the label was wrong. The injector is fixed and the case moved to `data/cases/invalid/`.
- t12-long (gpt-oss-120b): the daily quota ran out after the memory-off arm, which escalated a clean trace after 19 calls and 66k tokens.

## Findings
- **H2 is not supported as built.** Memory used more tokens than the growing conversation on all three cases. Two reasons:
  - Paged memory re-sends the task, final answer and a 40-line step index for every item.
  - The request cap added the same day (drop the oldest tool results) already keeps the growing conversation small.

  Next: cut the index from memory (the agent can call `list_tool_calls`), then measure again.
- **On long traces, H1 shows the agent's real advantage.** The baseline must shrink 40 results to fit one request, and it cannot re-run tools, so it passed a fabricated result. Both agent arms caught it with `rerun_tool`. The fabricated-result catch is the one result in favour of the agent design, and it comes from a deterministic check, not from reading more carefully.
- **Counting claims need tools, not reading.** Without `aggregate_step`, the agent paged through 50 rows and ran out of calls.
- 3 paired cases and 1 repeat: these are signals for what to build next, not results to generalise.
