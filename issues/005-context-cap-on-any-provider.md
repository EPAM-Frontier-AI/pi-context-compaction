---
id: "005"
title: Caps that work on any provider, measured in Pi's tokens (remove the OpenRouter-only route)
type: AFK
---

## What to build

This is a general Pi plugin, meant to be released and used on whatever provider a Pi user runs. Its caps (`auto-hard`, `model-hard`) instead work only through its own `guarded-openrouter` provider, with four allow-listed model IDs (`guard.ts` `IDS`, `allowedModel`, `hardSettingsReady`). Anyone on another provider gets a nudge and no cap.

Make the plugin provider-independent and simpler. Compatibility with earlier settings and earlier study conditions is **not** required. Remove what this replaces; don't keep it alongside.

- **One unit: Pi's context tokens** (`ctx.getContextUsage().tokens`, as the legacy mode already uses) for the warning, the caps and the per-request notice. That's the same number Pi reports as `tokensBefore`. Remove the bytes/4 "local units" as a user-facing unit. Rename the settings so the unit is plain (e.g. `warnAtTokens`, `capAtTokens`) and drop the old names.
- **Turn-boundary cap on any provider** (the everyday cap).
  - **When it fires:** when a run settles past `capAtTokens`, the plugin asks Pi to compact (`ctx.compact()`), then continues the task, the way the legacy `timing` mode continues after `compact_context`. It never fires mid-turn.
  - **What writes the summary:** Pi's own summarizer, so any extension on `session_before_compact` still applies.
  - **What it records:** a `context-cap-compaction` entry with tokens before, the cap and the outcome.
  - **Modes:** it works with `model-soft` (the nudge and the collapse tool) and with plain automatic use.
- **Hard cap on any provider, or none.**
  - **Option A, provider-independent.** If a strict per-request limit can be enforced without wrapping a provider, keep it: check the outgoing request in Pi's `before_provider_request` hook and refuse it if it's over. Register last, and document what a later handler could still change. Then delete `guarded-openrouter`, the allow-list and the settings checks that only served it.
  - **Option B, remove it.** If not, remove the hard modes and their provider route entirely.
  - Either way, nothing is tied to one provider or model list.
- **Simplify while here.** Remove code that only served the old study setup. Keep the README short: what each mode does, its guarantee, and how to configure it.
- **Stays generic.** No knowledge of teams, roles, session names or any particular repository.

## Acceptance criteria

- [ ] **Offline tests.**
  - The turn-boundary cap fires once per crossing, never mid-turn, and re-arms after the context drops. A failed compaction is recorded and doesn't loop.
  - Every remaining mode works with at least two fake providers of different API kinds.
  - No provider or model allow-list remains (a test greps the source).
- [ ] **Live dry run (`proof: runtime`)** on Pi 1.8.0 with one cheap model. Use either
  - `openai/subq-savant-1.4` as a custom OpenAI-compatible provider at `https://api.subq.ai/v1`, with `SUBQ_API_KEY` from the environment, never written to project files; or
  - `openrouter/openai/gpt-6-luna` through Pi's OpenRouter auth.

  With `model-soft`, a low warning (e.g. 3000) and a low cap (e.g. 8000):
  - the warning appears;
  - the cap triggers one Pi compaction after the turn;
  - the task continues;
  - the entries are in the session file.

  If a hard cap remains, show that it refuses one oversized request on the same provider. Record the model and the approximate cost.
- [ ] README and CHANGELOG describe the break plainly: settings renamed, unit changed, and the OpenRouter-only route removed.

## Blocked by

None.

## Changes during delivery (11 Dec 2026)

- **No continue turn.** The cap fires after a run has finished, so there is nothing to continue. In a live run, a "Continue the task." message made the model do unrequested work. The cap now compacts and waits for the next prompt, and a completed compaction re-arms it.
- **Hard cap: Option B (removed).** Pi 1.8 sends the request anyway when a `before_provider_request` handler fails, so no provider-independent hard limit is possible.
