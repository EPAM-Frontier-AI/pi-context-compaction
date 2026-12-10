---
id: "005"
title: Release 0.2.0, verified on Pi 1.8, so other repositories can pin a tag
type: AFK
---

## What to build

Nothing has been released since 0.1.0, and 0.1.0 itself has no tag. Everything since then sits under "Unreleased": the unified entry point, `model-soft`, `collapse_context` and `retrieve_context`, and the hard modes. `package.json` still says 0.1.0. The README's only pinning advice is "append `@` and a commit hash".

Another repository wants to install the package at project scope, in `model-soft` mode, on non-OpenRouter models, by a released version. It can't until a release exists.

- Move the Unreleased entries under `## 0.2.0`, leaving an empty `## Unreleased` above it. Set `package.json` to `0.2.0`.
- Tag `v0.2.0`. Tag the 0.1.0 commit `v0.1.0` too, if it can be identified.
- README:
  - the install line shows the tag, and says that pinning the tag's commit (`@<sha>`) is the immutable form;
  - "Tested with" names the Pi version this release was verified on;
  - the test command names the Pi package path (`PI_PACKAGE_DIR=…/pi-coding-agent npm test`).
- No behaviour change goes into this release. #004 (events) is not required for it.

## Acceptance criteria

- [ ] `PI_PACKAGE_DIR=<Pi 1.8.0's pi-coding-agent> npm test` passes.
- [ ] **Live check (`proof: runtime`)** on Pi 1.8.0, done once by hand with one cheap non-OpenRouter model (e.g. a `github-copilot/*` model). No evaluation.
  - **Project scope.** Install from the tag into a trusted scratch project's `.pi/settings.json`, next to several other common packages (e.g. pi-intercom, pi-retry) and one extension that supplies its own compaction summary on `session_before_compact`.
  - **Config from the project file.** `.pi/context-compaction.json` (`model-soft`, low warning such as 2000) is picked up. The config entry shows `sources.strategy: project`.
  - A request carries the soft-threshold notice.
  - One `collapse_context` succeeds and leaves a `context-collapse` entry.
  - One `retrieve_context` returns an archived message.
  - **After a `/compact`:** record whether the collapsed note and its `[archived ids: …]` survive the other extension's summary (this relates to #001). Record the result, whichever way it goes.
  - **Bad config.** An invalid key in the project config produces a visible failure and the documented `context-compaction-config` error entry.
- [ ] CHANGELOG has `## Unreleased` (empty), then `## 0.2.0`, then `## 0.1.0`. Tags exist on origin. The tag's commit is stated in the release notes.

## Blocked by

None.
