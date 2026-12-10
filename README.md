# Pi context compaction

Let your coding agent summarize a stretch of conversation without deleting the original from its Pi session. For example, it can keep a note about a build fix instead of sending 200 lines of compiler output on every request.

| Tool the model can call | What it does | Available in |
|---|---|---|
| `collapse_context(start_id, end_id, summary)` | Replaces a range of **active** messages with a model-written note listing the original message IDs. | `model`, `model-soft`, `model-hard` |
| `retrieve_context(id)` | Returns one message previously archived by `collapse_context` on this session branch. Long text may be truncated. It doesn’t search history or unpack Pi’s native summaries. | Same three modes |
| `compact_context()` | Asks Pi to run its native summarizer. The model chooses **when**, not which messages or what the summary says. | Legacy `timing` strategy in model mode |

`off` and `auto-hard` add no model-callable tools. `/context-compaction` is a command **you** type to inspect the settings. If Pi later summarizes the model’s note, the list of IDs can disappear from view even though the originals remain saved. See [how history access works in Pi, Cursor and Claude Code](docs/history-access.md) and the [planned improvements](issues/BACKLOG.md).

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
| Limit the size of each request | `auto-hard` lets Pi summarize; `model-hard` lets the model choose. |

## What warns, and what stops

A mistake in your settings or an edge case in labelling does not stop a session. An unknown setting is ignored, and an invalid value is ignored too, so the next source (or the default) applies to that key. A configuration file that can't be read is treated as absent. Each of these shows a warning, and the `context-compaction-config` entry in the session lists them under `warnings`. If a request's labels can't be matched to Pi's session, that one request goes out unlabelled and without a size notice, a `context-labels-skipped` entry records the reason, and the next request tries again. The only thing that refuses a request is a hard budget (`auto-hard`, `model-hard`) turning down one that is over its limit. Every entry the extension writes carries `schemaVersion: 1`.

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
- Haiku 5.5: `openrouter/anthropic/claude-haiku-5.5`, not supported by the guard on `main`)

</details>

**Across all three budgets**, model management was cheaper in 11 of 12 comparisons, but those savings can’t be credited to model-written summaries alone. All four models passed more at 32K than at 8K under both strategies. These budgets measure request size in local units, not provider tokens.

**Without a hard cap**, warning the models didn’t consistently improve scores. Haiku’s 16K warning group passed 73% versus 90% without warnings, with one timeout. We can’t attribute that drop to the warning.

### Model behaviour: when did they choose to summarize?

**Without a hard cap or a timing hint, none of the four models tried to summarize in 120 runs.** With warnings but still no cap, they tried eight times across 360 runs. Only one call succeeded.

Under a hard cap, Haiku used the tool most often. Each budget column below counts **runs with at least one successful model-written summary, out of 30**. The last column counts individual tool calls across the tested budgets: a model could try more than once in a run.

| Model | 8K | 16K | 32K | Successful calls / calls made |
|---|---:|---:|---:|---:|
| GLM 5.3 Flash | 1 | 0 | 0 | 1 / 1 |
| Luna | 0 | 2 | 0 | 3 / 5 |
| DeepSeek V4.1 Flash | 1 | 3 | 1 | 6 / 29 |
| Haiku 5.5 | **9** | 2 | 1 | **26 / 43** |
| Inkling 2 Mini (32K only) | Not tested | Not tested | 1 | 1 / 7 |

**How full was the conversation?** Across the four models tested at all three budgets, only 20 of 360 runs had a successful model-written summary. In **18 of those 20**, the request that prompted the first successful summary was already using **at least 90% of the local budget**. At 8K, Haiku wrote 22 summaries across nine runs; its first came at a median of **98% full**. The tool instructions said to consider summarizing at about 85%, so this shows when the models acted *with that guidance*, not a threshold they independently preferred.

Inkling 2 Mini (`openrouter/thinkingmachines/inkling-2-mini`) behaved differently in its separate 32K test: it repeated event IDs until its output ran out in 19 of 30 runs. It passed **7** with model management versus **20** with automatic summaries. We don’t yet know what triggered the repetition.

**Did they look anything up afterward?** In the 870 runs with the retrieval tool available, models wrote 38 successful summaries and made **zero retrieval calls**. In other words, 0 of 38 summaries had an original reopened through the tool. Most runs never produced a summary to reopen. That tells us what happened on these tasks, not whether retrieval would help on a longer one.

**How does that compare with NVIDIA’s research?** In NOOA, models *did* revisit archived material. [Figure 6](https://arxiv.org/html/2611.34147#S5.F6) reports the share of **compaction calls**, not runs, whose contents were later retrieved: **19%** for GPT-6.1 Sol, **7%** for Kimi K3, **3%** for DeepSeek V4 Pro and **14%** for Claude Opus 5.5. The authors call these lower bounds and flag Opus’s estimate as noisy because it rarely compacted. Timing also depended on instructions: at 128K, Kimi’s median first compaction moved from **84% full with the 85% hint to 29% without it** ([Figure 8](https://arxiv.org/html/2611.34147#S6.F8)). Our models, tasks, budgets and APIs were different. In particular, our unhinted runs had no artificial cap; they aren’t a repeat of NVIDIA’s same-budget timing test.

**What about longer tasks?** When debugging across several modules, remembering an error from the first hour might decide whether the fix works. On tasks like that, choosing what to keep could improve completion, not just cost. These ten tasks don’t establish that. We’d test it on longer jobs that need earlier clues, giving both strategies the same budget.

The idea draws on [*Letting Models Manage Their Own Context*](https://arxiv.org/abs/2611.34147); this is a Pi experiment recreating the approach, not a replication.

## Compatibility and development

Tested with **Pi 1.7.0**. Newer versions may work; they haven’t been verified. From a trusted checkout, load your changes with `pi -e ./context.ts --compaction-strategy model`. Extensions run with your Pi process’s permissions. Shortening what the model sees is **not** deleting or redacting the original session.

To run the offline tests, use Node 22+ and point `PI_PACKAGE_DIR` at your installed Pi package:

```sh
PI_PACKAGE_DIR=/path/to/node_modules/@earendil-works/pi-coding-agent npm test
```
