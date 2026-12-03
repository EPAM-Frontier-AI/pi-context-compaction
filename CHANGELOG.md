# Changelog

## Unreleased

- Add a small [issue backlog](issues/BACKLOG.md) for native-compaction preservation and two observed or identified reliability risks. Documentation only.

- List the extension’s tools before installation, report archive retrieval alongside NVIDIA’s NOOA findings, and explain how [native compaction affects access to older messages](docs/history-access.md). Documentation only.

- Add [model behaviour](README.md#model-behaviour-when-did-they-choose-to-summarize) to the experiment results: how often each model tried to summarize, how often it succeeded, and how full the context was at its first successful summary.

- Rewrite the README around trying, installing and removing the native Git package. Explain experimental results without requiring the raw score tables. Replace the commissioning-era guard status document with a [hard-budget setup guide](docs/hard-budgets.md) and declare the host-provided Pi AI peer dependency. No strategy or default changed.

- Document the [Terminal-Bench experiment results](README.md#experiment-results): hard-cap pass counts and costs, warning-arm outcomes, and the repeated-ID failure. Distinguish the measured Haiku variant from the models supported on `main`. No strategy or default changed.

- Add an offline, test-only Pi 1.7 serializer and eviction feasibility spike; it is not a provider-token cap or a deployable guard.
- Add an experimental unified entry point, selective collapse/retrieve tools, soft warnings, local-budget guarded modes and native-summary fallback with Pi-style configuration and preserved OpenRouter routing. Record privacy-safe local request checks; native Harbor commissioning exercised the guarded mechanisms, with provider rate limits reported separately.
- Make the unified strategy default `off` (opt-in). `off` and `auto-hard` expose no selective tools; `timing` exposes only its v1 `compact_context`. The model-managed strategies are `model`, `model-soft` and `model-hard`; see README for the paper-inspired study-label mapping.
- Remove the `context_catalog` tool. `model`, `model-soft` and `model-hard` expose exactly `collapse_context` and `retrieve_context`, and event IDs are shown inline as `[id:…]` labels on each selectable message in a request-only copy (Pi-specific projection, not part of the paper's API; the label text and the changed request layout are part of the measured condition). The protected initial instruction is never labelled; its original bytes remain intact, though the request-only meter can append a notice to it. Assistant turns are selectable only with nonempty text or tool calls, so thinking-only turns and failed or aborted attempts stay unlabelled and unselectable; for a provider that replays thinking as text, such a turn is also unselectable. Pi replays the prompt as one leading system message when the context list changes, so selective arms can differ in prompt-cache layout from `off`.
- Append the same neutral usage meter to an identifiable existing final user or tool message in model-managed modes, rather than creating a synthetic user turn. Replay previous notices byte-identically for unchanged, active messages to preserve request-prefix caching; replay is session-local and skips ambiguous messages. Record privacy-safe meter attempts without claiming delivery. The hard arm states its numerical budget and 85% guidance; the soft arm warns at its configured threshold.
- Collapse replaces the first selected event in place: its replacement carries an `[archived ids: …]` header and the model summary, the other selected events are omitted, and no trailing summary entry is appended. The original branch remains, and `retrieve_context` reaches each archived ID. A later collapse that reuses an earlier summary carries that summary's archived IDs forward.
- `auto-hard` no longer halts at the trigger when nothing older than the retained ten events exists. It defers, records `context-auto-deferred`, stays armed, and re-checks on each task request, so it can summarize once history grows while still above the trigger.
- Overflow eviction in both hard arms (`auto-hard` and `model-hard`) uses one shared path. It protects the initial instruction and the newest active group (the newest assistant call batch and every later event, including all its results and any later non-tool message), not the last ten events. The three-failed-fit stop is unchanged, and every dispatched request stays within budget.
- Every capped task request checks native tool pairing before dispatch. An unanswered call, orphan result or duplicate id refuses the request with a fixed `context-projection-unsafe` reason and a `CONTEXT_BUDGET unsafe projection` error; nothing is sent, and the run halts. This also covers a failed or aborted assistant turn that left a call without a result, so such a session refuses later capped requests.
- Block provider dispatch explicitly when the labelled request cannot be proven to match Pi's session projection, or when a context change made before the extension's check alters the labelled request (exact snapshot of label bytes and message contents at `context_with_system`), or when that snapshot cannot be computed (`label-error`). Changes made by handlers that run after that check, and by `before_provider_request` handlers, are not covered; the hard guard counts request size only, not label semantics. The run is aborted and a `context-dispatch-blocked` entry records a fixed reason code.

## 0.1.0

- Add an experimental model-requested native compaction tool and shared context warning for Pi 1.7.0. Include offline print-mode scheduling checks and a native Harbor configuration sketch.
- Correct the Harbor sketch's fully qualified task selector and clarify the offline cancellation evidence.
