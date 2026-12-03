---
id: "001"
title: Preserve selective summaries through Pi compaction
type: AFK
---

## What to build

Allow a model-authored summary of a collapsed message range, together with the references needed to retrieve its originals, to survive later Pi compaction. The originals already remain in the session; the problem is that Pi can summarize the note again and lose its archived IDs, leaving the model unable to find them. See [history access](../docs/history-access.md).

Preserve the useful collapsed representation, not the original messages in every request. Support Pi's automatic and manual compaction where the selected strategy allows them, without disabling unrelated extensions or silently weakening a hard budget. Keep the mechanism small and local; this issue does not authorize inference or a new service.

## Acceptance criteria

- [ ] A user can enable preservation and understand what is retained, what remains on disk and how to retrieve the original. Existing opt-out and unrelated strategies remain usable.
- [ ] After a selective collapse followed by native Pi compaction, the model-facing context retains the model-written note and usable archive references, and `retrieve_context` can return the original on the active branch. Demonstrate both automatic and manual compaction in Pi using deterministic offline fixtures. `proof: runtime`
- [ ] Repeated compaction, session reload and multiple or nested collapses do not silently lose references or expose a different branch's originals; tests cover these cases.
- [ ] If preserving the notes cannot fit an applicable hard budget, fail or report the limitation explicitly rather than silently exceeding the cap or claiming the originals remain discoverable. Test this boundary.
- [ ] Document any remaining limitations, and preserve the original saved messages; do not send them automatically as a substitute for the summary.

## Blocked by

None — can start immediately.
