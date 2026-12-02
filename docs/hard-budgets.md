# Set a per-request budget

Use a hard budget when you want to limit how much conversation Pi sends on **each request**. You don’t need this setup to use `model` or `model-soft`. A budget is measured in local units, not provider tokens, dollars or the total usage of a session.

## Start a capped session

1. Use a separate Pi agent directory so your normal sessions keep their own settings. In the shell where you’ll start Pi, run:

   ```sh
   export PI_CODING_AGENT_DIR="$HOME/.pi/hard-budget"
   pi install git:github.com/EPAM-Frontier-AI/pi-context-compaction
   ```

   Set `OPENROUTER_API_KEY` in your environment. Don’t put the key in project files.
2. Merge these fields into `$PI_CODING_AGENT_DIR/settings.json`, keeping the `packages` entry written by `pi install`. They turn off Pi’s usual compaction and cache warming so the extension can enforce the budget. Cache warming is an agent-wide setting, not a project setting.

   ```json
   {
     "compaction": { "enabled": false, "keepRecentTokens": 0 },
     "cacheWarming": "off"
   }
   ```

3. Start Pi in the project you want to work on:

   ```sh
   pi --provider guarded-openrouter --model deepseek/deepseek-v4.1-flash-1017 \
     --compaction-strategy auto-hard --compaction-budget 16000
   ```

   Type `/context-compaction` to confirm `auto-hard` and `16000`. Switch to `model-hard` in the same command if you want the model to choose what to summarize. Close the shell when you’re done, or `unset PI_CODING_AGENT_DIR` to return to the default Pi directory.

The supported OpenRouter model IDs are `deepseek/deepseek-v4.1-flash-1017`, `openai/gpt-6-luna`, `thinkingmachines/inkling-2-mini` and `z-ai/glm-5.3-flash`. The Haiku results used a [separate experimental revision](https://github.com/EPAM-Frontier-AI/pi-context-compaction/tree/532cefc6ce71567d6300368d4f4111267f20cc7f) with OpenAI-compatible transport. The guard on `main` does **not** support Haiku.

## What happens near the limit?

`auto-hard` asks Pi to summarize older history at 80% of the budget by default. `model-hard` gives the model guidance at 85%; it can use `collapse_context` to replace a range of events with a summary and `retrieve_context` to read an original by ID. Tool calls and their results must stay together.

In either mode the guard checks the final request before sending it: it counts non-image JSON bytes divided by four (rounded up), plus 1,600 units per supported inline image. If the request won’t fit, Pi drops the oldest eligible complete event groups from the active context and retries. The first instruction and newest group are protected. If it still can’t fit, it stops rather than send an oversized request. Original events remain in the saved session. This guard covers the extension’s provider requests, not independent network calls or total spend.

## Customize the defaults

Use CLI flags for a single session, or save settings in `~/.pi/agent/context-compaction.json` or a trusted project’s `.pi/context-compaction.json`. Flags override environment variables, which override project settings, then personal settings.

| Flag | JSON key | Environment variable | Default |
|---|---|---|---|
| `--compaction-strategy` | `strategy` | `PI_CONTEXT_STRATEGY` | `off` |
| `--compaction-budget` | `budgetTokens` | `PI_CONTEXT_BUDGET_TOKENS` | `16000` local units |
| `--compaction-warning` | `warningTokens` | `PI_CONTEXT_WARNING_TOKENS` | `16000` local units (`model-soft`) |
| `--compaction-auto-ratio` | `autoTriggerRatio` | `PI_CONTEXT_AUTO_TRIGGER_RATIO` | `0.8` |
| `--compaction-keep-recent` | `keepRecentEvents` | `PI_CONTEXT_KEEP_RECENT_EVENTS` | `10` events for automatic summaries |
| `--compaction-max-retries` | `maxOverflowRetries` | `PI_CONTEXT_MAX_OVERFLOW_RETRIES` | `3` failed fits |

The earlier `timing` strategy is still available for comparison. It lets the model request Pi’s native summarizer instead of writing its own range summary; it isn’t needed for the modes in the [README](../README.md#which-mode-should-i-use).
