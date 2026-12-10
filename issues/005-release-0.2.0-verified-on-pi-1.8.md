---
id: "005"
title: Release 0.2.0, verified on Pi 1.8, so other repositories can pin a tag
type: AFK
---

## What to build

Nothing has been released since 0.1.0, and 0.1.0 itself has no tag. Everything since then (the unified entry point, `model-soft`, `collapse_context`/`retrieve_context`, the hard modes) sits under "Unreleased". `package.json` still says 0.1.0. The README's only pinning advice is "append `@` and a commit hash".

Another repository wants to install this package by a released version: Eval Foundry's Pi team, in `model-soft` mode. It can only do that once there is a tagged release.

- Move the Unreleased entries under `## 0.2.0`, leaving an empty `## Unreleased` above it. Set `package.json` to `0.2.0`. Tag `v0.2.0`, and tag the 0.1.0 commit `v0.1.0` retroactively if it can be identified.
- README: the install line shows a tag (`pi install git:github.com/EPAM-Frontier-AI/pi-context-compaction@v0.2.0`), and "Tested with" names the Pi version this release was verified on.
- No behaviour change goes into this release. #004 (events) is not required for it and stays separate.

## Acceptance criteria

- [ ] `npm test` passes against Pi 1.8.0's `pi-coding-agent`.
- [ ] Live check (`proof: runtime`), done once by hand on Pi 1.8.0, with no evaluation and one cheap model:
  - install from the tag into a scratch project;
  - `/context-compaction` shows `model-soft` and the configured warning;
  - with a low warning (e.g. 2000), a request carries the soft-threshold notice;
  - the session file has `context-compaction-config` and `context-meter-attempt` entries.
- [ ] CHANGELOG has `## Unreleased` (empty), then `## 0.2.0`, then `## 0.1.0`. Tags exist on origin.

## Blocked by

None.
