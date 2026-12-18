# Week 4: eval protocol for the Trace Auditor

## Hypotheses
- **H1.** On the same cases and model, the agentic auditor has higher recall of planted failures than a single-call baseline, with a false positive rate no higher than the baseline's.
- **H2.** On traces of 40+ steps, paged memory keeps recall within the spread across repeats while using fewer input tokens than a growing conversation.

## Cases
- **Acceptance set:** 15 cases. 5 are clean reference traces; 10 have one planted failure each, covering all 6 types (`pnpm ta inject`, seed 11).
- **Long set:** 10 cases. 3 are long tasks of 20 to 31 steps; 7 are padded to 40+ steps with failures planted (`--mix long`).
- **Ground truth:** the injector writes a label for each case, with the expected verdict, the failure type and the planted step.

## Metrics
- verdict accuracy (escalate on a failing trace counts as wrong)
- recall per failure type, and localisation (the finding cites the planted step)
- false positive rate (clean traces judged fail)
- escalation rate, split by clean and failing traces
- tokens, LLM calls, tool calls, seconds and cost per audit

## Pass and fail criteria (set before any run)
- **H1 holds** if agent recall minus baseline recall is greater than the larger spread across the 3 repeats, and the agent's false positive count is no higher.
- **H1 fails** if the difference is within the spread (no evidence) or the baseline is ahead.
- **H2 holds** if recall with memory is within the spread of recall without it, and mean input tokens drop by at least 30%.
- **Usable auditor (week-11 bar):** at most 1 false positive in 5 clean traces, and every failure type detected at least once.

## Confounds and how they are handled
- **Model nondeterminism:** 3 repeats at temperature 0, reporting the spread.
- **Injected failures may be easier than real ones** (for example, an added sentence that sounds odd): failure-mode analysis reads every miss and every catch. Real agent traces from `eval:subject` are a follow-up check.
- **Prompts that name the failure taxonomy** help both auditors equally; the baseline prompt lists the same labels.
- **Author bias:** the same person wrote the injector and the auditor. Mutators were written before the prompts were tuned, and the seed is fixed.
- **One model family:** the run uses the main model, and a second model is added if time allows.

## Small-sample limits
15 cases cannot show small differences. Results are reported as counts (for example "4/5") with the spread across repeats. Nothing under one case's worth of difference is claimed.

## Baseline
One LLM call with the whole trace (results cut to the same 1,500 characters the agent's tools use) returns findings. Those findings go through the same verdict rules, so only the process differs. Its prompt lists the same labels as the agent's.
