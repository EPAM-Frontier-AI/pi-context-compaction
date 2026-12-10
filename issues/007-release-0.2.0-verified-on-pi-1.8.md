---
id: "007"
title: Release 0.2.0, verified on Pi 1.8, so other repositories can pin a tag
type: AFK
---

## What to build

Nothing has been released since 0.1.0, and 0.1.0 itself has no tag. Everything since then sits under "Unreleased": the unified entry point, `model-soft`, `collapse_context` and `retrieve_context`, and the hard modes. `package.json` still says 0.1.0. The README's only pinning advice is "append `@` and a commit hash".

Another repository wants to install the package at project scope, in `model-soft` mode with the turn-boundary cap (005) and the warn-and-continue behaviour (006), on non-OpenRouter models, by a released version. It can't until a release exists. This is a breaking release: settings renamed, unit changed, OpenRouter-only route removed.

- Move the Unreleased entries under `## 0.2.0`, leaving an empty `## Unreleased` above it. Set `package.json` to `0.2.0`.
- Tag `v0.2.0`. Tag the 0.1.0 commit `v0.1.0` too, if it can be identified.
- README:
  - the install line shows the tag, and says that pinning the tag's commit (`@<sha>`) is the immutable form;
  - "Tested with" names the Pi version this release was verified on;
  - the test command names the Pi package path (`PI_PACKAGE_DIR=…/pi-coding-agent npm test`).
- This release ships 005 and 006 plus everything already under Unreleased. #004 (events) is not required for it.

## Acceptance criteria

- [ ] `PI_PACKAGE_DIR=<Pi 1.8.0's pi-coding-agent> npm test` passes.
- [ ] **Live check (`proof: runtime`)** on Pi 1.8.0, done once by hand. No evaluation. Use one of:
  - `openai/subq-savant-1.4` as a custom OpenAI-compatible provider at `https://api.subq.ai/v1`, with `SUBQ_API_KEY` from the environment. This is the non-OpenRouter case, so prefer it.
  - `openrouter/openai/gpt-6-luna` through Pi's OpenRouter auth.

  Record which model was used and the approximate cost.
  - **Project scope.** Install from the tag into a trusted scratch project's `.pi/settings.json`, next to several other common packages (e.g. pi-intercom, pi-retry) and one extension that supplies its own compaction summary on `session_before_compact`.
  - **Config from the project file.** `.pi/context-compaction.json` (`model-soft`, a low warning such as 3000 and a low cap such as 8000, using 005's setting names) is picked up. The config entry shows `sources.strategy: project`.
  - A request carries the soft-threshold notice.
  - One `collapse_context` succeeds and leaves a `context-collapse` entry.
  - One `retrieve_context` returns an archived message.
  - **After a `/compact`:** record whether the collapsed note and its `[archived ids: …]` survive the other extension's summary (this relates to #001). Record the result, whichever way it goes.
  - The cap triggers one Pi compaction at a turn boundary, and the task continues (005).
  - **Bad config (006).** An unknown key and a bad value produce warnings and the session keeps working.
  - **Label overhead.** Measure the tokens that ID labels and notices add per request on one long-ish session (e.g. 200+ messages), using the provider's reported prompt tokens with labelling on and off. Report it in the README. If labels cost more than about 10 tokens per message, file a follow-up to make them cheaper, for example by putting the label inside the message's existing text instead of a separate block.
- [ ] CHANGELOG has `## Unreleased` (empty), then `## 0.2.0`, then `## 0.1.0`. Tags exist on origin. The tag's commit is stated in the release notes.

## Blocked by

[005](./005-context-cap-on-any-provider.md), [006](./006-soft-modes-warn-and-continue.md).

## Release record (11 Dec 2026)

Released as `v0.2.0` at commit `98904d7`. `npm test` on Pi 1.8.0: 62 of 62.

**Live check on `98904d7`, Pi 1.8.0.** `subq/subq-savant-1.4` (OpenAI-compatible, `https://api.subq.ai/v1`), run in an interactive pane in a trusted scratch project. That project loaded this package next to pi-intercom, pi-retry, pi-web-access, pi-btw, pi-model-sort and pine-of-glass, plus another extension that supplies compaction summaries on `session_before_compact`.

The project config was `model-soft`, warn at 3,000, cap at 12,000, plus two unknown keys. It produced:
- **Config:** warnings for both unknown keys; `sources` of `project` for all three settings.
- **Meter:** entries with the soft warning attached.
- **Collapse:** one `collapse_context` (5 targets) and its `context-collapse` entry. The range included an inter-session message.
- **Retrieve:** `retrieve_context` returned an archived file read.
- **Cap:**
  - It fired after a finished run at 17,713 tokens.
  - The other extension wrote the summary, and the cap entry carried Pi's `firstKeptEntryId`, `41817e78`.
  - No extra turn followed.
- **Manual `/compact` straight after:** Pi's "Nothing to compact", recorded as failed by that extension.

**Earlier live run, on `0fb32e6`:**
- **Cap:** fired twice.
- **A message sent during a compaction:** queued, then handled afterwards; nothing aborted.
- **The note left by a collapse:**
  - its content survived the later summary;
  - its archived ids did not (see 001).
- **Copied labels:** models copied `[id:…]` labels into replies, which is now discouraged in the tool description.

**Label overhead:** about 8.5 prompt tokens per message. That is one 223-message session, resumed with the same prompt with labelling off and on: 10,854 vs 12,751 prompt tokens. It's under the 10-token line, so no follow-up.

Cost: a few US cents of SubQ usage.
