---
id: "004"
title: Emit context-compaction events that other extensions can observe
type: AFK
---

## What to build

Let other Pi extensions observe what this extension does without this package knowing anything about them. Today another extension can log Pi's own compactions through `session_compact`, but cannot see this extension's warnings or model-written collapses. Emit them on Pi's shared extension bus (`pi.events`):
- a warning was shown (tokens, threshold);
- a range was collapsed (number of messages, tokens before and after, model);
- an archived message was retrieved;
- an automatic compaction failed or the hard cap was exhausted (the existing `context-auto-failed` and `context-cap-exhausted` cases).

Use namespaced event names such as `context-compaction:collapse`. The payloads are plain data carrying a `schemaVersion`: no session names, roles or team concepts. The consumer adds those.

## Acceptance criteria

- [ ] Each listed action emits one event with a documented payload, in every strategy where the action exists. Strategies without the action emit nothing.
- [ ] A deterministic synthetic listener extension receives the events with no inference. With no listener, provider requests are byte-identical to before. `proof: runtime`
- [ ] The README lists event names and payloads in one short section.

## Blocked by

None — can start immediately.
