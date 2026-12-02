# Pi context compaction

Give your coding agent a choice about what to remember. Say Pi has just fixed a build: the error and the fix still matter, but the next step probably doesn’t need 200 lines of compiler output. With this extension, the model can replace that stretch of conversation with a note. If it needs the exact error later, it can look up the original. The saved session stays intact.

## Install and try it

If you already use [Pi](https://pi.dev), install directly from Git and start a session with your usual model. **The repository is currently private**; Git needs read access.

```sh
pi install git:github.com/EPAM-Frontier-AI/pi-context-compaction
pi --compaction-strategy model
```

Type `/context-compaction` in Pi. If it shows `model`, you’re ready: work as usual and let the model choose when to summarize. The extension is **off by default**. To use it without the flag, put `{"strategy": "model"}` in `~/.pi/agent/context-compaction.json`. To pin an installation, append `@` and a commit hash to the Git source. To uninstall:

```sh
pi remove git:github.com/EPAM-Frontier-AI/pi-context-compaction
```

## Which mode should I use?

| If you want to… | Choose |
|---|---|
| Let the model decide what to summarize and when | `model`. Pi’s own automatic compaction remains available if enabled. |
| Remind the model when the conversation gets long | `model-soft`. Set a warning with e.g. `--compaction-warning 16000`; this is not a limit. |
| Limit the size of each request | `auto-hard` lets Pi summarize; `model-hard` lets the model choose. Both need the [OpenRouter budget setup](docs/hard-budgets.md). |

## Experiment results

**Letting the model choose usually saved money. It didn’t consistently solve more tasks.** We ran ten Terminal-Bench 2.1 tasks three times each. A pass meant finishing correctly before the deadline; all 30 attempts per setting counted, including interruptions.

**At the default budget (16K), what changed?** “Auto” means Pi chose when to summarize; “Model” means the model chose. Pass rates are the share of attempts solved. Costs are recorded US dollars for **all 30 attempts**, not the price of one success.

| Model | Auto: passed | Model: passed | Auto: cost | Model: cost | Cost saving |
|---|---:|---:|---:|---:|---:|
| GLM 5.3 Flash | 63% | 47% | $0.53 | $0.29 | 46% |
| Luna | 20% | 33% | $0.26 | $0.20 | 25% |
| DeepSeek V4.1 Flash | 53% | 53% | $0.69 | $0.36 | 48% |
| Haiku 5.5 | 60% | 63% | $0.69 | $0.42 | 39% |

DeepSeek passed **16 of 30 either way**, for about half the cost with model management. GLM also cost less, but passed **14 instead of 19**. Percentages are rounded; savings use unrounded costs. Ten tasks are too few to establish that two strategies are equally accurate.

<details>
<summary>Smaller and larger budgets (8K and 32K), and exact model IDs</summary>

| Budget | Model | Auto: passed | Model: passed | Auto: cost | Model: cost |
|---:|---|---:|---:|---:|---:|
| 8K | GLM 5.3 Flash | 33% | 33% | $0.29 | $0.16 |
| 8K | Luna | 17% | 17% | $0.09 | $0.14 |
| 8K | DeepSeek V4.1 Flash | 23% | 27% | $0.29 | $0.24 |
| 8K | Haiku 5.5 | 23% | 30% | $0.77 | $0.31 |
| 32K | GLM 5.3 Flash | 70% | 73% | $0.60 | $0.51 |
| 32K | Luna | 50% | 57% | $0.62 | $0.34 |
| 32K | DeepSeek V4.1 Flash | 83% | 87% | $0.74 | $0.56 |
| 32K | Haiku 5.5 | 70% | 77% | $0.71 | $0.51 |

- GLM 5.3 Flash: `openrouter/z-ai/glm-5.3-flash`
- Luna: `openrouter/openai/gpt-6-luna`
- DeepSeek V4.1 Flash: `openrouter/deepseek/deepseek-v4.1-flash-1017`
- Haiku 5.5: `openrouter/anthropic/claude-haiku-5.5` ([experimental guard revision](https://github.com/EPAM-Frontier-AI/pi-context-compaction/tree/532cefc6ce71567d6300368d4f4111267f20cc7f), not supported by the guard on `main`)

</details>

**Across all three budgets**, model management was cheaper in 11 of 12 comparisons, but those savings can’t be credited to model-written summaries alone. All four models passed more at 32K than at 8K under both strategies. These budgets measure request size in local units, not provider tokens.

**Without a hard cap**, models successfully summarized a passage only once in 360 attempts with warnings enabled. Scores went both ways. Haiku’s 16K warning group passed 73% versus 90% without warnings, with one timeout. We can’t attribute that drop to the warning.

One caution: in a separate 32K test, Inkling 2 Mini (`openrouter/thinkingmachines/inkling-2-mini`) repeated event IDs until its output ran out in 19 of 30 attempts. It passed **7** with model management versus **20** with automatic summaries. We don’t yet know what triggered the repetition.

**What about longer tasks?** When debugging across several modules, remembering an error from the first hour might decide whether the fix works. On tasks like that, choosing what to keep could improve completion, not just cost. These ten tasks don’t establish that. We’d test it on longer jobs that need earlier clues, giving both strategies the same budget.

The idea draws on [*Letting Models Manage Their Own Context*](https://arxiv.org/abs/2611.34147); this is a Pi experiment, not a replication. The [full report with model IDs, scores and uncertainty](https://github.com/EPAM-Frontier-AI/eval-foundry/blob/907d54ed1dbbbbbc93a96f8cf6306000527b54c5/docs/evidence/172-pi-context-compaction-report.md) and [per-task results](https://github.com/EPAM-Frontier-AI/eval-runs/tree/9952436ea74da915e6e90db0dcec9dfaeefd30bc/experiments/pi-context-compaction/172/synthesis) are in private companion repositories.

## Compatibility and development

Tested with **Pi 1.7.0**. Newer versions may work; they haven’t been verified. From a trusted checkout, load your changes with `pi -e ./context.ts --compaction-strategy model`. Extensions run with your Pi process’s permissions. Shortening what the model sees is **not** deleting or redacting the original session.

To run the offline tests, use Node 22+ and point `PI_PACKAGE_DIR` at your installed Pi package:

```sh
PI_PACKAGE_DIR=/path/to/node_modules/@earendil-works/pi-coding-agent npm test
```
