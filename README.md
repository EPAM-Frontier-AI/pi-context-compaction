# Pi context compaction

Give your coding agent a choice about what to remember. Say Pi has just fixed a build: the error and the fix still matter, but the next step probably doesn’t need 200 lines of compiler output. With this extension, the model can replace that stretch of conversation with a note. If it needs the exact error later, it can look up the original. The saved session stays intact.

## Try it in one session

If you already use [Pi](https://pi.dev), start it with your usual model and these two options:

```sh
pi -e git:github.com/EPAM-Frontier-AI/pi-context-compaction --compaction-strategy model
```

Type `/context-compaction` in Pi. If it shows `model`, you’re ready: work as usual and let the model choose when to summarize. Nothing was added to your settings. **The repository is currently private**; if the clone fails, check that Git has read access.

### Install it for regular use

```sh
pi install git:github.com/EPAM-Frontier-AI/pi-context-compaction
pi --compaction-strategy model
```

The extension is **off by default**. To use it without the flag, put `{"strategy": "model"}` in `~/.pi/agent/context-compaction.json`. To pin an installation, append `@` and a commit hash to the Git source. To uninstall:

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

- **Room to work mattered.** With the smallest budget (8K), success ranged from about one in six attempts to one in three. At 32K it ranged from half to nearly nine in ten. All four models in this comparison improved, whoever did the summarizing. These budgets measure request size in local units, not provider tokens.
- **At the same budget, model management cost 15–60% less in 11 of 12 comparisons.** Ten of those 11 had at least as many passes. In the other, recorded cost fell by 46%, but the model passed **14 attempts instead of 19**. We can’t tell how much of the saving came from the summaries themselves.
- **Warnings rarely led to a summary.** With warnings enabled but no hard limit, models successfully summarized a passage **once in 360 attempts**. Scores went both ways: at one threshold a model fell from 27 to 22 passes, with one timeout. We can’t attribute that drop to the warning.

One caution: in a separate 32K test, Inkling 2 Mini (`openrouter/thinkingmachines/inkling-2-mini`) repeated event IDs until its output ran out in 19 of 30 attempts. It passed **7** with model management versus **20** with automatic summaries. We don’t yet know what triggered the repetition.

**What about longer tasks?** When debugging across several modules, remembering an error from the first hour might decide whether the fix works. On tasks like that, choosing what to keep could improve completion, not just cost. These ten tasks don’t establish that. We’d test it on longer jobs that need earlier clues, giving both strategies the same budget.

The idea draws on [*Letting Models Manage Their Own Context*](https://arxiv.org/abs/2611.34147); this is a Pi experiment, not a replication. The [full report with model IDs, scores and uncertainty](https://github.com/EPAM-Frontier-AI/eval-foundry/blob/907d54ed1dbbbbbc93a96f8cf6306000527b54c5/docs/evidence/172-pi-context-compaction-report.md) and [per-task results](https://github.com/EPAM-Frontier-AI/eval-runs/tree/9952436ea74da915e6e90db0dcec9dfaeefd30bc/experiments/pi-context-compaction/172/synthesis) are in private companion repositories.

## Compatibility and development

Tested with **Pi 1.7.0**. Newer versions may work; they haven’t been verified. From a trusted checkout, load your changes with `pi -e ./context.ts --compaction-strategy model`. Extensions run with your Pi process’s permissions. Shortening what the model sees is **not** deleting or redacting the original session.

To run the offline tests, use Node 22+ and point `PI_PACKAGE_DIR` at your installed Pi package:

```sh
PI_PACKAGE_DIR=/path/to/node_modules/@earendil-works/pi-coding-agent npm test
```
