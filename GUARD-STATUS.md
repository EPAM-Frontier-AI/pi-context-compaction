# Context strategies: commissioning candidate

The unified Pi 1.7.0 entry point is `context.ts`; `index.ts` remains the unchanged v1 timing extension. The private local commissioning pin is `055eeb5e33ff68bf916fbb223691b7b15efeb4b1`. Native Harbor diagnostics have exercised the mechanisms below; they do not establish general reliability or constitute a measured comparison. The launch owner must still freeze and verify each run's configuration, route, evidence and budget. Provision the entire pinned package directory read-only: `context.ts` imports sibling modules; mounting that file alone is insufficient.

## Commissioning observations

With Harbor 0.27.0 and Pi 1.7.0, Luna (`openrouter/openai/gpt-6-luna`, high) made 13 provider-priced guarded requests and exercised selective collapse, retrieval, an eviction retry and the three-fit stop. The stock verifier's raw result is preserved; the hinted, cap-exhausted diagnostic is not a policy score.

DeepSeek Flash (`openrouter/deepseek/deepseek-v4.1-flash-1017`, high), on a requested Fireworks route, produced three native summaries and continued under the local guard. Its final provider shared-pool HTTP 429 was a rate limit, not a policy grade. An earlier requested route encountered an account privacy-policy rejection; the diagnostic did not relax that policy. These are separate external outcomes, not evidence that the guard failed.

| Strategy | Behavior |
|---|---|
| `off` / `Ext-A` | Passthrough: no selective tools or context meter. |
| `timing` | v1 `compact_context` behavior, with `PI_CONTEXT_MODE` selecting v1's model or auto mode. |
| `Int-A` | Paginated context catalog, model-authored event-range collapse, archive retrieval by ID, and a neutral local-usage indicator; no threshold hint or artificial cap. |
| `Int-B-Soft` | The same tools and indicator, plus advice at the configured soft warning threshold; no artificial cap. |
| `Int-B-Hard` | The same tools, an 85%-of-budget guideline and near-budget warning, plus the guarded route below. |
| `Ext-B` | Guarded route plus native-summary compaction when the next task request reaches the configured ratio (default 80%). The trigger rearms after a legal task request drops below the threshold; it does not repeatedly compact an unchanged over-threshold context. |

## Local units and guard

The guard measures `ceil(UTF-8 bytes / 4) + 1600 × image count`. It measures the complete final JSON after replacing each recognized inline image URL's base64 body with an empty body; system text, schemas, tool calls/results, replayed reasoning and JSON framing remain. Only inline base64 PNG, JPEG, GIF and WebP image parts are supported; unknown image forms and unsupported multimodal content are rejected. The fixed reserve is a deterministic research convention, **not an exact or conservative bound on provider-billed tokens**. Actual provider usage is retrospective. The indicator describes the estimate immediately before its short notice is appended; the guard then counts the final request including that notice.

Every checked capped task or summary request adds a native `context-request-check` custom entry with only `kind`, `units`, `budget` and `outcome`: `allowed`, `blocked`, `auto-trigger` or `unsupported` (`units` is null for unsupported input). `allowed` means the local guard admitted the request, not that the provider received or answered it. These entries contain no payload or credentials.

For capped development checks, select `guarded-openrouter`, use one of the four frozen model IDs, set `PI_CONTEXT_STRATEGY` to `Ext-B` or `Int-B-Hard`, and set a positive `PI_CONTEXT_BUDGET_TOKENS`. The Pi agent settings must include `compaction.enabled=false`, `compaction.keepRecentTokens=0` and `cacheWarming="off"`; a conflicting effective setting prevents dispatch. The first two let this extension own native compaction boundaries; disabling cache warming avoids additional, differently scheduled requests. They are condition settings, not general Pi defaults. For comparisons, explicitly align non-policy settings across arms.

The `guarded-openrouter` alias changes the recorded provider name. Its literal model ID and Pi-resolved OpenRouter metadata, including `compat.openRouterRouting`, are carried to Pi's native serializer. A checked model mismatch, route mismatch or provider switch is rejected. Harbor's combined `--model guarded-openrouter/openai/gpt-6-luna` spelling and credential forwarding were exercised in the diagnostic; set `model_api_key_name: OPENROUTER_API_KEY` in Harbor. Verify the actual credential propagation, requested versus observed route, loading and accounting for each launch. Trusted extension code and the subject's own independent network clients are outside this guard's security boundary.

An oversized ordinary request is withheld. The shared fallback removes the failed assistant attempt and oldest eligible complete event group through native `context_edit`, preserving the first user instruction and the last configured number of visible events (default 10); then it retries. Three consecutive failed fits by default, unsupported input or no eligible group produces `context-cap-exhausted`. Original entries remain in raw session history. Pi's JSON print mode may still exit zero; consumers must classify the native marker independently of the verifier.

`Ext-B` uses Pi's native summary helper with a pairing-safe explicit retained-event boundary. Its native compaction entry embeds the original text instruction verbatim in the summary, rather than retaining the original user event; a non-text initial instruction fails closed. It keeps at least the last configured 10 events, expanding the boundary as needed for whole tool batches. Oversized summary requests are withheld and use the same oldest-complete-group policy on the older summary input, up to three failed fits; every dropped group is recorded and raw events remain archived. If no eligible group exists, it stops immediately. A trigger with no compactable history records `context-auto-failed` and sends no task request; consumers must account for that marker as well as `context-cap-exhausted`. Compaction records carry summary usage and retained/dropped IDs. Two successive compactions were exercised offline. User cancellation, queued work and general Harbor classification remain unverified; reconcile provider billing and summary usage for each job.

## Configuration

Settings resolve as **CLI flags > `PI_CONTEXT_*` environment > trusted project JSON > agent-directory JSON > defaults**. The files are `<agent-dir>/context-compaction.json` and, only in a trusted project, `<cwd>/.pi/context-compaction.json`. Flags are `--compaction-strategy`, `--compaction-budget`, `--compaction-warning`, `--compaction-auto-ratio`, `--compaction-keep-recent` and `--compaction-max-retries`. Corresponding environment names are `PI_CONTEXT_STRATEGY`, `PI_CONTEXT_BUDGET_TOKENS`, `PI_CONTEXT_WARNING_TOKENS`, `PI_CONTEXT_AUTO_TRIGGER_RATIO`, `PI_CONTEXT_KEEP_RECENT_EVENTS` and `PI_CONTEXT_MAX_OVERFLOW_RETRIES`. Effective values and their sources are saved in `context-compaction-config`. Invalid values fail closed.

```json
{
  "strategy": "Int-B-Soft",
  "budgetTokens": 16000,
  "warningTokens": 16000,
  "autoTriggerRatio": 0.8,
  "keepRecentEvents": 10,
  "maxOverflowRetries": 3
}
```

`/context-compaction` and a status line report settings in UI modes; they do not alter settings. The catalog is paginated, collapse validates whole tool call/result pairs and protects the initial user instruction, and retrieval returns archived events from the active branch. A catalog preview may retain a short excerpt after collapse, and retrieval may truncate large text. Archive images are returned as image blocks.

## Offline checks

`PI_PACKAGE_DIR=/absolute/path/to/node_modules/@earendil-works/pi-coding-agent npm test` runs deterministic tests against installed Pi 1.7.0. Test providers pass an explicit recording fetch to Pi's native serializer and use `http://127.0.0.1:9`; no test needs an external provider. The tests cover the unified modes, selective collapse/retrieve, Pi settings and precedence, literal model IDs/routing, unknown images, native summaries, initial-instruction and paired-event retention, bounded fallback and the terminal marker. These offline checks do not prove all provider, Harbor or extension interactions; the live observations above are limited to the named diagnostics. The earlier global-fetch isolation mistake and its correction are recorded in `test/GATE1.md`.
