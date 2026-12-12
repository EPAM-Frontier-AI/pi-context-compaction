---
id: "009"
title: Never label the model's own turns; strip copied labels (fixes repeated event-ID output)
type: AFK
---

Supersedes 002.

## Problem

Under `model` and `model-soft`, every selectable message gets a leading `[id:…]` text block (`labels.mjs`, `labelMessage`), and that includes the model's **own** past replies. The model therefore sees its turns begin with a label, and it learns that pattern:

- Live on the Pi team (12 Dec 2026), replies opened with `[id:18227242]`.
- pi/qa looped, emitting a column of bare `[id:…]` lines until the run was aborted.
- In the preserved study, Inkling 2 Mini repeated event IDs until its output ran out in 19 of 30 runs at 32K.
- A copied label in a reply is itself replayed and labelled, so the pattern can feed itself.

NVIDIA's NOOA harness hit the same failure and fixed it this way. `src/nooa/context_blocks/formatter.py` in nvidia-nemo/labs-OO-Agents tags only framework or user events (`<sys tag="N">`). Assistant events "pass through **unwrapped** so the model's past turns replay exactly as it produced them. Wrapping them (the old `<agent>` tag) taught models to emit `<agent>...</agent>` literally in new outputs." Ranges like `"2..40"` still cover the assistant turns between tags.

## Change

1. **No label on assistant messages.** Label only user, custom and tool-result messages. Assistant turns stay selectable through ranges: `collapse_context` takes the labelled endpoints, and the turns between them are included. Tool call/result pairs stay whole.
2. **Strip copied labels.** Before an assistant reply is replayed in a request, remove any `[id:…]` the model wrote (a standalone line, or a leading or trailing one). Do it only in the request-only copy; the session keeps the original bytes.
3. **Update the tool descriptions** for the new addressing: endpoints are labelled messages, and the model's own turns are covered by ranges.
4. **README:** remove the "nothing filters replies" note, describe the new rule, and bump the version (minor; the measured condition changes).

## Acceptance

- [ ] Tests first:
  - no assistant message is ever labelled;
  - a range between two labelled messages collapses the assistant turns between them;
  - a tool call and its result stay together;
  - a reply full of copied labels is replayed with none, while the session keeps the original;
  - ordinary text mentioning `[id:` in prose is not mangled (only whole label tokens are removed).
- [ ] Live check, cheap:
  - Inkling 2 Mini (`openrouter/thinkingmachines/inkling-2-mini`) at 32K with `model-soft`, on a synthetic long task. Repeated-ID endings must drop from 19/30 to 0 in a small sample, with N stated;
  - one Luna low (`openrouter/openai/gpt-6-luna`) session that collapses and retrieves successfully.
- [ ] Release tagged. The EF Pi team pin (`.pi/settings.json` in eval-foundry) moves to the release.
