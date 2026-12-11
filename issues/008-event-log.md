---
id: "008"
title: "An event log of compactions, collapses and retrievals, released as 0.3.0"
type: AFK
---

## Outcome

A user can see how models and Pi use compaction without parsing session files. With `logFile` set, every session appends one JSON line per event:
- session start;
- each compaction, whoever triggered it: the cap, Pi's threshold or overflow, or `/compact`;
- failed compactions;
- collapses and retrievals, including refused calls.

Each line carries the time, the team and member from the session name, the session id, the model, and for compactions the tokens before and after on the same footing. Asked for by Eval Foundry, whose Pi team turns it on and views it with its own dashboard.

## Acceptance

- [x] `logFile` setting (flag, env, project and agent file); off by default; a write failure warns once and the session continues.
- [x] Pi's own compactions are logged through `session_compact`, with `kind` from Pi's reason. The cap's own compaction is `cap`.
- [x] `tokensAfter` carries the system-prompt and tool overhead, so before minus after is what was freed.
- [x] Refused collapse and retrieval calls are logged.
- [x] Offline tests on Pi 1.8.0 and 1.9.1: 72/72. qa: GO (`5fde270`), GO on the delta (`f958d78`).
- [x] Live: `openrouter/openai/gpt-6-luna`, cap 3000. A cap compaction was logged with team `pi`, member `proof`, the model, and 26,275 → 15,385 tokens.
- [x] Released as `v0.3.0`.

## Not included

A collapse still pending when a session ends leaves no line. `/compact` typed during the cap's own compaction is logged as `cap`.
