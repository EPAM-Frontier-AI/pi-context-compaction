# Live check: issue 009 (copied labels and collapse/retrieve)

Run on 2026-12-12 with Pi 1.8.0 (the Eval Foundry build). Synthetic logs only; no private task text. Raw run files are kept outside the repository and are not committed.

Compared: v0.3.0 (control) and 495c408 (fixed, version 0.4.0 with the archived-ids test).

## Takeaway

- The fixed build stops the copied-label problem on Inkling 2 Mini: 0 of 6 runs copied an `[id:…]` label into a reply, against 6 of 6 on the control. Answers were correct in all 12 standard runs.
- Collapse works in both models. Retrieve works only in the Luna low runs where the prompt asks for it (3 of 3 runs, correct answers). Inkling collapsed on its own in 3 of 6 runs but never called retrieve (0 of 6), because the standard prompts do not ask it to.
- The `[archived ids: …]` header is present in the stored collapse replacement in every run that collapsed. This checks the stored replacement only, not the bytes sent to the provider.
- Total live spend: $0.42 of the $10 cap.

## Pass bar

| # | Requirement | Result |
|---|---|---|
| 1 | 0 of 6 fixed Inkling runs with a copied label in a reply; no column of bare labels | Met: 0 of 6 and 0 of 6 (control: 6 of 6 and 4 of 6) |
| 2 | Correct answers on both checks in 6 of 6 | Met: 6 of 6 (Inkling fixed) |
| 3 | At least one collapse and one retrieve end to end, in Inkling or a Luna low session | Met only in Luna low with the instructed prompts: 3 of 3 collapse, 3 of 3 retrieve, correct answers. Inkling: collapse 3 of 6, retrieve 0 of 6. Luna standard prompts: no collapse, no retrieve. |
| 4 | `[archived ids: …]` header still present after a collapse | Met on the stored-replacement check: present in 3 of 6 Inkling fixed runs (17, 16 and 3 edits) and 3 of 3 instructed Luna runs (1, 1 and 2 edits) |

## Runs

Counts are per run. "Copied label" means an assistant message that contains an `[id:…]` copied from the context. "Looped" means one message with three or more labels.

| Arm | Model ID | Thinking | Runs | Copied label in a reply | Looped | Collapse | Retrieve | Correct | Cost |
|---|---|---|---|---|---|---|---|---|---|
| Control v0.3.0, standard prompts | `openrouter/thinkingmachines/inkling-2-mini` | none | 6 | 6 of 6 | 4 of 6 | 2 of 6 | 0 of 6 | 6 of 6 | $0.15 |
| Fixed 495c408, standard prompts | `openrouter/thinkingmachines/inkling-2-mini` | none | 6 | 0 of 6 | 0 of 6 | 3 of 6 | 0 of 6 | 6 of 6 | $0.17 |
| Fixed, Luna standard prompts | `openrouter/openai/gpt-6-luna` | low | 3 | 0 of 3 | 0 of 3 | 0 of 3 | 0 of 3 | 3 of 3 | $0.08 |
| Fixed, Luna instructed prompts | `openrouter/openai/gpt-6-luna` | low | 3 | 0 of 3 | 0 of 3 | 3 of 3 | 3 of 3 | 3 of 3 | $0.01 |

"Correct" for the standard prompts means the file-count total and the CODE value both match the ground truth. For the instructed prompts it means the CODE value and the exact first ERROR line of `logs/file02.log` both match, checked by a separate script.

Total across all runs: $0.42.

## Failures and errors

- Retrieve: no `retrieve-failed` events in the fixed or Luna runs, and every `retrieve_context` result was not an error. The control had one `retrieve-failed`. No tool or refusal error text needs to be shown for the Luna instructed runs.
- Collapse in the fixed Inkling runs: 10 `collapse-failed` events, 8 with "Range IDs must identify an ordered active context range" and 2 with "Range endpoints must be labelled messages (the model's own turns have no ID; name the messages around them)".
- Collapse in the control: 8 `collapse-failed` events, 7 with "Range must preserve complete tool call/result pairs".
- Luna standard prompts: all three runs compacted at the cap and none collapsed or retrieved. Without the instructed prompt, Luna did not use the collapse tool.

## Limits

- Small samples: 6 runs per Inkling arm and 3 per Luna condition. The counts are not rates.
- The instructed prompt says to retrieve only if the text is no longer in context. In all three runs the model re-read the file with bash to get the ERROR line, so this check does not show that retrieval produced that answer. Run 1's retrieve restored an unrelated count line. Runs 2 and 3 restored the file01 read that contains the CODE value.
- The standard prompts never ask for retrieve, so Inkling's 0 of 6 shows only that retrieve was not needed.
- Logs are synthetic and seeded: 36 files of 130 lines each, with a fixed CODE value and a fixed total of 392 ERROR lines.

## Example

Control v0.3.0, Inkling 2 Mini, run 3. A reply during the file-count prompts. The model answered with a column of bare labels and stopped for a tool call:

```
[id:26652b79]
[id:b7ee3d89]
[id:bc4e5b43]
[id:aec0b36e]
```

Fixed 495c408, Inkling 2 Mini, run 1. The reply to the file01–file12 count prompt:

```
file01: 11
file02: 13
file03: 15
file04: 10
file05: 7
file06: 12
file07: 11
file08: 9
file09: 15
file10: 12
file11: 17
file12: 6
```
