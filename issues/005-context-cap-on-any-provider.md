---
id: "005"
title: A context cap that works on any provider, measured in Pi's tokens
type: AFK
---

## What to build

Pi works with many providers, but this extension's only cap (`auto-hard`/`model-hard`) works on one route: its own `guarded-openrouter` provider, with four allow-listed model IDs (`guard.ts` `IDS`). The guard wraps that provider to measure the exact outgoing bytes. That was what the Terminal-Bench study needed, and it shipped as the only cap. Anyone on another provider gets a nudge (`model-soft`) and no cap.

Add a cap for the model-managed soft mode that works on any provider:

- **New setting `capTokens`** (default 0, meaning off), usable with `model-soft`. Read it from the same sources and in the same precedence as the other settings (`config.mjs`).
- **Behaviour.** When a run settles (`agent_settled`, not mid-turn) and the context is at or above `capTokens`, the extension asks Pi to compact (`ctx.compact()`).
  - Pi's own summarizer writes the summary. Any extension hooked on `session_before_compact` still applies.
  - The extension then continues the task, the same way the legacy `timing` mode continues after `compact_context`.
  - It records a `context-cap-compaction` entry: tokens before, cap, and the outcome.
- **Guarantee, stated in the README.** "Compacts at the next turn boundary once over the cap". It is not "no request exceeds the cap": one long turn can overshoot, and Pi's own overflow handling remains the last resort. The strict byte cap stays as the OpenRouter study modes. They are documented as such, not as the general way to cap.
- **One unit.** Measure the soft warning, the cap and the per-request notice in Pi's own context estimate (`ctx.getContextUsage().tokens`, which the legacy mode already uses). Then they match Pi's `tokensBefore` and any compaction log.
  - Keep the bytes/4 unit only where the strict guard needs it.
  - Rename or document `warningTokens` so its unit is no longer ambiguous.
  - Record the unit in `context-compaction-config`.
- **Stays generic.** No knowledge of teams, roles, session names or any particular repository.

## Acceptance criteria

- [ ] **Offline tests.**
  - The cap fires at a turn boundary over the cap.
  - It doesn't fire under the cap, or mid-turn.
  - It fires once per crossing, and re-arms after the context drops.
  - A failed compaction is recorded and doesn't loop.
  - It works with a provider other than OpenRouter (a fake one).
- [ ] **Live dry run (`proof: runtime`)** on Pi 1.8.0. Use one cheap model: either
  - `openrouter/openai/gpt-6-luna` through Pi's OpenRouter auth; or
  - `openai/subq-savant-1.4` as a custom OpenAI-compatible provider at `https://api.subq.ai/v1`, with `SUBQ_API_KEY` taken from the environment (never written to project files).

  With `model-soft`, a low warning (e.g. 3000) and a low cap (e.g. 8000):
  - the warning appears;
  - the cap triggers one Pi compaction after the turn;
  - the task continues;
  - the entries are in the session file.

  Record which model was used and the approximate cost.
- [ ] README: one short section on the soft cap, its guarantee, and how it differs from the strict study modes.

## Blocked by

None.
