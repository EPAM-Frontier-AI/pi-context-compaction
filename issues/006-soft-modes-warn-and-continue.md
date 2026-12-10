---
id: "006"
title: Soft modes warn and continue instead of stopping the session
type: AFK
---

## What to build

Today any problem stops the session:
- A configuration problem aborts every run. `config.mjs` throws on an unknown key or a bad value, and the guard then aborts in `before_agent_start`.
- A labelled request that can't be matched to Pi's session projection is blocked (`context-dispatch-blocked`, `selective.ts`).

That suits the strict study modes, where carrying on would corrupt a measurement. In everyday use, through `off`, `model`, `model-soft` and the new soft cap, it stops someone's long-running session over a typo or an edge case.

For the non-strict modes:

- **Unknown key:** a visible warning (`ctx.ui.notify` when there is a UI, plus stderr). The key is ignored.
- **Bad value:** a warning, and that key falls back to its default. The other keys keep their configured values.
- **Unreadable or invalid file:** a warning, then the remaining sources (agent, env, flags) apply as if the file were absent.
- **Labels can't be matched:** that request is sent unlabelled, with no meter notice, and a `context-labels-skipped` entry records the reason code. The session continues, and the next request tries labelling again.
- **Logging:** every one of these cases records a session entry (`context-compaction-config` with a `warnings` list, or `context-labels-skipped`), so a log reader can report it.

The strict modes (`auto-hard`, `model-hard`) keep their fail-closed behaviour, and the README says why.

## Acceptance criteria

- [ ] **Offline tests**, one per case above:
  - the session continues;
  - the right warning and entry appear;
  - the strict modes still stop on the same inputs.
- [ ] **Live dry run (`proof: runtime`)** with the same cheap model as 005, Luna via OpenRouter or SubQ Savant 1.4. With a project config containing an unknown key and a bad value, the session starts, shows the warnings, and a turn completes.
- [ ] README: one short paragraph on which modes warn and which stop.

## Blocked by

None. It can run alongside 005; the two touch the same config code, so land them one after the other.
