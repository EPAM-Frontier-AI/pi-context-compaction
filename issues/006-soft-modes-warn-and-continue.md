---
id: "006"
title: Problems warn and continue instead of stopping the session
type: AFK
---

## What to build

Today any problem stops the session:
- A configuration problem aborts every run. `config.mjs` throws on an unknown key or a bad value, and the extension then aborts in `before_agent_start`.
- A labelled request that can't be matched to Pi's session projection is blocked (`context-dispatch-blocked`, `selective.ts`).

So a typo or an edge case stops someone's long-running session. Compatibility with the old stop-on-error behaviour is not required, and there is no `strict` switch.

- **Unknown key:** a visible warning (`ctx.ui.notify` when there is a UI, plus stderr). The key is ignored.
- **Bad value:** a warning, and that key falls back to its default. The other keys keep their configured values.
- **Unreadable or invalid file:** a warning, then the remaining sources (agent, env, flags) apply as if the file were absent.
- **Labels can't be matched:** that request is sent unlabelled, with no meter notice, and a `context-labels-skipped` entry records the reason code. The session continues, and the next request tries labelling again.
- **Logging:** every one of these cases records a session entry (`context-compaction-config` with a `warnings` list, or `context-labels-skipped`), so a log reader can report it.
- **The one exception:** if 005 keeps a hard cap, that cap refuses an oversized request, because refusing is its job. Nothing else stops the session.

## Acceptance criteria

- [ ] **Offline tests**, one per case above: the session continues, and the right warning and entry appear.
- [ ] **Live dry run (`proof: runtime`)** with the same cheap model as 005, SubQ Savant 1.4 or Luna via OpenRouter. With a project config containing an unknown key and a bad value, the session starts, shows the warnings, and a turn completes.
- [ ] README: one short paragraph on what warns and what, if anything, stops.

## Blocked by

None. It touches the same config code as 005, so land the two one after the other.
