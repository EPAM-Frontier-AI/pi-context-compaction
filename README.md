# Pi context compaction

An opt-in extension for experimenting with how an agent manages its conversation context. It lets the model summarize a chosen range of past events and retrieve originals later, or lets the harness compact automatically under a local budget.

The design is inspired by NVIDIA’s [*Letting Models Manage Their Own Context*](https://arxiv.org/abs/2611.34147). We tested those ideas in Pi on ten Terminal-Bench tasks, not in the paper’s harness. See the [experiment results](#experiment-results).

## Quick start

Nothing is installed or enabled automatically. Load the extension explicitly from a trusted checkout:

```sh
pi -e /path/to/pi-context-compaction/context.ts \
  --compaction-strategy model-soft --compaction-warning 16000
```

In interactive Pi, `/context-compaction` shows the effective configuration. The unified entry point defaults to `off` when no strategy is selected. Normal `pi` without `-e` does not load this checkout unless you separately configure or install it. Pi’s `--no-extensions` disables **all** extensions, not just this one.

## Experiment results

**Under a hard cap, letting the model manage its history usually cost less. Giving it more room was a more consistent way to get tasks done.** All four models we tested at every budget passed more trials at 32K than at 8K under *both* strategies. With no artificial cap, warning the model rarely led to a summary.

We used Pi 1.7.0 on ten selected Terminal-Bench 2.1 tasks, with three attempts per task at `high` reasoning. Each score below counts passes **out of all 30 attempts**, using the stock verifier and original deadline. Timeouts and provider interruptions stay in the denominator. The 8K, 16K and 32K settings are the extension’s [local units](#hard-local-budgets), not provider token counts.

### Hard cap: model or automatic summaries?

Read each cell as **model-managed passes vs automatic passes** (`model-hard` vs `auto-hard`). Both policies use the same local cap and can drop old events if a request won’t fit.

| Model (exact ID) | 8K | 16K | 32K |
|---|---:|---:|---:|
| GLM 5.3 Flash (`openrouter/z-ai/glm-5.3-flash`) | 10 vs 10 | 14 vs 19 | 22 vs 21 |
| Luna (`openrouter/openai/gpt-6-luna`) | 5 vs 5 | 10 vs 6 | 17 vs 15 |
| DeepSeek V4.1 Flash (`openrouter/deepseek/deepseek-v4.1-flash-1017`) | 8 vs 7 | 16 vs 16 | 26 vs 25 |
| Haiku 5.5 (`openrouter/anthropic/claude-haiku-5.5`) | 9 vs 7 | 19 vs 18 | 23 vs 21 |

- **Cost:** Model management cost about 15–60% less in 11 of these 12 comparisons, using recorded usage, not an independently reconciled invoice. Ten of those 11 had at least as many passes. The exceptions matter: GLM at 16K was cheaper but passed five fewer trials; Luna at 8K cost 46% **more** for the same five passes.
- **What the models actually did:** Only 20 of 360 model-managed hard-cap trials completed a model-written summary, versus 169 of 360 automatic trials completing a native summary. The cost difference is between whole policies; we can’t credit it to better summaries or conclude that accuracy was equal.
- **A failure worth watching:** Inkling 2 Mini (`openrouter/thinkingmachines/inkling-2-mini`) was tested separately at 32K only under hard caps: **7 vs 20** passes. In 19 of its 30 model-managed trials, it repeated event IDs until it hit its output limit. One uncapped GLM trial also ended this way. The trigger isn’t known.

### No hard cap: does a warning help?

Both strategies kept the selective tools, inline IDs, usage meter and Pi’s native automatic compaction. Only `model-soft` added threshold guidance; **no warning** means `model`, not stock Pi.

| Model (same IDs as above) | No warning | Warn at 8K | Warn at 16K | Warn at 32K |
|---|---:|---:|---:|---:|
| GLM | 23 | 22 | 26 | 26 |
| Luna | 22 | 22 | 21 | 23 |
| DeepSeek | 26 | 25 | 25 | 29 |
| Haiku | 27 | 28 | 22 | 25 |

Across 360 warning-arm trials the extension recorded **2,695 warning attempts, one successful collapse, seven rejected collapse calls and no retrievals**. A recorded warning is not proof the model saw it. Haiku’s 16K warning arm passed five fewer trials than its unhinted arm, with one timeout and no collapse calls. Its exploratory task-resampling interval (−33.3 to 0 percentage points) includes no difference. There was no consistent accuracy benefit from warnings on these tasks.

These are results for ten tasks, not a full benchmark ranking. Run order was fixed and shared-host load varied. The main study used [revision `d70abdab`](https://github.com/EPAM-Frontier-AI/pi-context-compaction/tree/d70abdab49b24085bed3c3cf456bf8239367a157). Haiku used a [separate experimental revision](https://github.com/EPAM-Frontier-AI/pi-context-compaction/tree/532cefc6ce71567d6300368d4f4111267f20cc7f) with OpenAI-compatible transport; the guard on `main` does not support Haiku. For the five stock baselines, stricter within-cap scores and uncertainty, see the [study report](https://github.com/EPAM-Frontier-AI/eval-foundry/blob/907d54ed1dbbbbbc93a96f8cf6306000527b54c5/docs/evidence/172-pi-context-compaction-report.md) and [per-task results and analysis](https://github.com/EPAM-Frontier-AI/eval-runs/tree/9952436ea74da915e6e90db0dcec9dfaeefd30bc/experiments/pi-context-compaction/172/synthesis) (private repositories).

## Strategies

| Strategy | Context behavior | Model-visible context tools | Paper-inspired study label |
|---|---|---|---|
| `off` | No extension compaction or meter | None | Ext-A |
| `auto-hard` | Harness compacts at 80% of a hard local budget | None | Ext-B |
| `model` | Model chooses when to compact; no threshold hint or hard local cap | Collapse and retrieve | Int-A |
| `model-soft` | Model chooses, with a soft threshold warning | Collapse and retrieve | Int-B-Soft |
| `model-hard` | Model chooses, with 85% guidance, a stated budget and a hard local cap | Collapse and retrieve | Int-B-Hard |
| `timing` | Legacy model-triggered native Pi compaction | `compact_context` in model mode | — |

`collapse_context` replaces a selected range of active events with a model-written summary in the first event's position. It preserves the original instruction and keeps tool calls paired with their results. The summary lists archived IDs, and `retrieve_context` returns an original event by ID. Selectable event IDs are shown inline, without a separate catalog tool; the protected initial instruction, failed or aborted assistant turns, and thinking-only assistant turns are not labelled. Original events remain in the session history; compaction is not deletion or a privacy boundary. If overflow fallback later evicts a summary, its visible list of archived IDs is also removed.

All three model-managed strategies add a neutral local-usage indicator to an identifiable final user or tool message. Earlier notices are replayed unchanged while their messages remain in context so the meter need not rewrite that part of the request. This does not guarantee a provider cache hit. They describe earlier request attempts, not current usage; some may come from requests that were blocked. This is a Pi-specific adaptation, not a separate user turn. Unidentifiable synthetic messages and initial messages containing images are skipped; replay state resets on session start. `model` has no timing instruction; comparing it with stock Pi changes the tools, inline IDs and meter together.

The `timing` strategy is separate from the selective strategies: it lets the model request Pi’s native summarizer instead of writing a range summary itself. The standalone legacy entry point `index.ts` remains available for that behavior.

## Configuration

Choose a strategy with `--compaction-strategy` or `PI_CONTEXT_STRATEGY`. The remaining flags are optional:

| Flag | Environment variable | Purpose |
|---|---|---|
| `--compaction-budget` | `PI_CONTEXT_BUDGET_TOKENS` | Hard local budget for `auto-hard` and `model-hard` |
| `--compaction-warning` | `PI_CONTEXT_WARNING_TOKENS` | Soft warning threshold for `model-soft` |
| `--compaction-auto-ratio` | `PI_CONTEXT_AUTO_TRIGGER_RATIO` | `auto-hard` trigger as a fraction of the budget; default `0.8` |
| `--compaction-keep-recent` | `PI_CONTEXT_KEEP_RECENT_EVENTS` | Minimum recent events retained by `auto-hard` automatic summaries; default `10` |
| `--compaction-max-retries` | `PI_CONTEXT_MAX_OVERFLOW_RETRIES` | Maximum failed fits before stopping; default `3` |

Configuration can also be placed in `context-compaction.json` in the Pi agent directory, or in a trusted project’s `.pi/` directory. Precedence is **flags → environment → trusted project → agent directory → defaults**. Use `/context-compaction` to check the resolved values.

### Hard local budgets

`auto-hard` and `model-hard` require the `guarded-openrouter` provider and Pi settings that give the extension control of compaction:

```json
{
  "compaction": { "enabled": false, "keepRecentTokens": 0 },
  "cacheWarming": "off"
}
```

For example, after putting those settings in the chosen Pi agent directory and setting `OPENROUTER_API_KEY` in your environment:

```sh
pi -e /path/to/pi-context-compaction/context.ts \
  --provider guarded-openrouter --model deepseek/deepseek-v4.1-flash-1017 \
  --compaction-strategy model-hard --compaction-budget 16000
```

The guarded provider currently supports `openai/gpt-6-luna`, `deepseek/deepseek-v4.1-flash-1017`, `thinkingmachines/inkling-2-mini` and `z-ai/glm-5.3-flash` on OpenRouter. It checks the complete outgoing request after transformations, using `ceil(non-image UTF-8 JSON bytes / 4) + 1600 × inline images`. These are **local units**, not provider tokens or a billing limit. Unsupported image forms fail closed. `auto-hard` defers its automatic summary if no older events can be compacted while retaining the recent suffix. Requests that do not fit use the same bounded oldest-complete-event fallback in both hard-budget strategies, protecting the initial instruction and newest active event or tool batch; exhaustion stops dispatch.

The uncapped strategies leave Pi’s native compaction settings in effect. To isolate model-controlled behavior from Pi’s automatic compaction, disable the latter explicitly in the relevant Pi settings. In Pi 1.7.0 that also disables native overflow compact-and-retry recovery.

## Compatibility and development

The extension targets Pi `1.7.0`. Load the whole checkout: `context.ts` imports sibling files. Extensions run with the agent’s permissions, so use only a trusted version. The local meter and warnings are Pi-specific adaptations; their placement and wording are not claimed to match the paper exactly.

For offline checks with Node 22+ and an installed Pi 1.7.0:

```sh
export PI_PACKAGE_DIR=/path/to/node_modules/@earendil-works/pi-coding-agent
npm test
```

See [GUARD-STATUS.md](GUARD-STATUS.md) for hard-budget mechanics, supported models and limitations. Provider usage and summary costs should be recorded separately from the local estimate.
