# Pi context compaction

Two opt-in ways to keep a long [Pi](https://pi.dev) session small, on any provider and any model:

- **Model-managed context** (`model`, `model-soft`): the model replaces a stretch of conversation with its own short note, and can read the original back by ID. Nothing is deleted from the session.
- **A turn-boundary cap** (`capAtTokens`): when a run ends past a size you choose, Pi compacts with its own summarizer, ready for the next prompt.
- **An event log** (`logFile`): one line per compaction, collapse and retrieval, so you can see how models and Pi actually use it.

Everything is measured in **Pi's context tokens**, the number Pi reports as `ctx.getContextUsage().tokens`. It is Pi's estimate, not the provider's bill. The extension reads Pi's messages and that number only, so it has no list of providers or models.

| Tool the model can call | What it does | Available in |
|---|---|---|
| `collapse_context(start_id, end_id, summary)` | Replaces a range of **active** messages with a model-written note listing the original message IDs. | `model`, `model-soft` |
| `retrieve_context(id)` | Returns one message previously archived by `collapse_context` on this session branch. Long text may be truncated. It doesn't search history or unpack Pi's native summaries. | `model`, `model-soft` |

`off` adds no tools. `/context-compaction` is a command **you** type to show the effective settings. If Pi later summarizes the model's note, the list of IDs can disappear from view even though the originals remain saved; see [how history access works in Pi, Cursor and Claude Code](docs/history-access.md) and the [planned improvements](issues/BACKLOG.md).

## Install and try it

```sh
pi install git:github.com/EPAM-Frontier-AI/pi-context-compaction@v0.4.0
pi --compaction-strategy model-soft --compaction-warn-at 8000 --compaction-cap-at 40000
```

Type `/context-compaction` in Pi to confirm the settings. The extension is **off by default**. A tag can be moved; for an immutable pin, append `@` and the tag's commit hash instead. To uninstall:

```sh
pi remove git:github.com/EPAM-Frontier-AI/pi-context-compaction
```

## Modes and guarantees

| Setting | What it does | What it guarantees |
|---|---|---|
| `strategy: off` (default) | Nothing, apart from the cap if you set one. | Requests are Pi's own. |
| `strategy: model` | Adds the two tools, labels each user message, note and tool result `[id:…]` in a request-only copy (never the model's own replies), and appends a short notice with the current size (`[Context estimate: N tokens before this notice.]`) to the final message. | The original messages stay in the session. The first instruction is never labelled or collapsed. A collapse names the first and last labelled message of a range; the model's own turns between them are covered, and tool calls and their results stay together (a tool result at the start brings the turn that made the call). |
| `strategy: model-soft` | `model`, plus a warning in that notice once the context reaches `warnAtTokens`. | The warning is advice. It stops nothing. |
| `capAtTokens` (any strategy) | When a run **settles** with the context past the cap, asks Pi to compact with Pi's own summarizer (so any extension on `session_before_compact` still applies). Nothing else is sent: the run is over, and the next prompt starts from the compacted context. | One compaction attempt per settled run, never in the middle of a turn. It adds no turn of its own, so it cannot loop. After a failed or aborted attempt it waits until the context has been seen back under the cap. |

**Overhead.** Labels and the notice added about 8.5 prompt tokens per message in one measurement: a 223-message session on one model, resumed twice with the same prompt, cost 12,751 prompt tokens with `model-soft` against 10,854 with `off`. Treat this as an estimate, not a bound.

**The model's own turns are never labelled.** A model that sees its past replies begin with `[id:…]` learns to write one: live models opened replies with a label, and one looped on a column of bare labels until the run was aborted. So labels go only on user messages, notes and tool results. A label the model copies into a reply anyway is removed from every replay of that reply, in the request-only copy (the session keeps the original bytes), and only whole label tokens are removed: alone on a line, or at the start or end of the text. A mention in the middle of a sentence stays. The `collapse_context` description also says never to write one. NVIDIA's NOOA harness made the same choice for the same reason (assistant events pass through unwrapped).

**There is no hard per-request limit.** Pi's `before_provider_request` hook cannot refuse a request (an error there is logged and the request is sent anyway), and Pi's token number is an estimate that trails the request actually being built. A limit that looked strict would not be. The cap above is the guard.

Things to know about the cap:

- It fires when a run ends, not between the turns inside a run. A single long prompt that grows past the cap is compacted after it finishes, before the next prompt.
- Pi decides what a compaction can drop: it keeps the last `compaction.keepRecentTokens` tokens (20,000 by default). Set the cap well above that, or lower `keepRecentTokens`, otherwise Pi answers "Nothing to compact" and the entry records a failure. A large system prompt or tool list counts toward Pi's number but is never compacted, so allow for it.
- The extension does not touch Pi's own automatic compaction. If both are on, they do not coordinate.
- After a compaction Pi's estimate is unknown until the next response, so the meter adds no notice to that one request.

## Configuration

Flags override environment variables, which override a trusted project's `.pi/context-compaction.json`, which overrides `~/.pi/agent/context-compaction.json`. All sizes are Pi tokens; `0` switches a size off.

| Flag | JSON key | Environment variable | Default |
|---|---|---|---|
| `--compaction-strategy` | `strategy` | `PI_CONTEXT_STRATEGY` | `off` (`off`, `model`, `model-soft`) |
| `--compaction-warn-at` | `warnAtTokens` | `PI_CONTEXT_WARN_AT_TOKENS` | `16000` (used by `model-soft`) |
| `--compaction-cap-at` | `capAtTokens` | `PI_CONTEXT_CAP_AT_TOKENS` | `0` (no cap) |
| `--compaction-log-file` | `logFile` | `PI_CONTEXT_LOG_FILE` | `""` (no log). A relative path is taken from the session's working directory. |

## What warns, and what stops

Nothing in this extension stops a session or refuses a request.

- **Settings:** an unknown or removed setting is ignored. An invalid value (including a quoted number or a misspelt strategy) is ignored too, so the next source, or the default, applies to that key. An unreadable configuration file counts as absent. Each shows as a warning, and the `context-compaction-config` entry lists them under `warnings`.
- **Strategy setup:** if the model tools cannot be set up, the session continues without them and the problem is a warning.
- **Labels:** if a request's labels cannot be matched to Pi's session, or something changed them after labelling, that one request goes out unlabelled and without a notice, a `context-labels-skipped` entry records the reason, and the next request tries again.
- **The cap:** a compaction that fails or is aborted is recorded in a `context-cap-compaction` entry and nothing else happens.

## Event log

With `logFile` set, every session appends one JSON line per event to that file. Several Pi sessions can share one file on a local disk; each line is one append, so lines don't interleave (network mounts don't guarantee that). A relative path is taken from each session's working directory, so roles that must share a file should start in the same directory or use an absolute path. Logging never stops a session: if the file can't be written, you get one warning and logging is off for the rest of that session. Writes are synchronous, so a stalled filesystem would stall Pi too. Delete the file to start a clean log.

Every line has `v` (`1`), `ts` (ISO time), `event`, `team` and `member` (from the session name: `pi/dev` gives team `pi` and member `dev`; a name without `/` gives no team), `session` (Pi's session id) and `model` (`provider/id`).

| `event` | When | Extra fields |
|---|---|---|
| `start` | Session start | `strategy`, `warnAtTokens`, `capAtTokens`, `warnings` |
| `compaction` | Pi compacted, for any reason | `kind`: `cap` (this extension's cap), `threshold` or `overflow` (Pi's own automatic compaction), `manual` (`/compact`; one typed while the cap is compacting is logged as `cap`); `tokensBefore` (Pi's context size); `tokensAfter` (Pi's estimate of the messages left plus the same system-prompt and tool overhead as before, so `tokensBefore − tokensAfter` is what the compaction freed; `null` if unknown) |
| `compaction-failed` | A compaction failed or was aborted | `kind`, `error` (at most 300 characters), `aborted` |
| `collapse` | A `collapse_context` took effect | `targets` (number of messages folded into the note), `tokens` (context size then, or `null`) |
| `collapse-failed` | A `collapse_context` call was refused, or its turn didn't complete (a collapse still pending when the session ends leaves no line) | `error` |
| `retrieve` | A `retrieve_context` returned a message | `id` |
| `retrieve-failed` | A `retrieve_context` call was refused | `error` |

Only sessions with the extension loaded write lines.

## Session entries

Every entry the extension writes carries `schemaVersion: 2`. Custom entries keep their fields in `data`.

| Entry | When | Fields |
|---|---|---|
| `context-compaction-config` | Session start | `strategy`, `warnAtTokens`, `capAtTokens` (the effective values), `unit` (`"tokens"`), `sources` (per setting: `default`, `agent`, `project`, `env` or `cli`), `warnings` (list of text), `automaticCompactionEnabled` (Pi's own setting) |
| `context-meter-attempt` | Each request that got a notice | `strategy`, `tokens` (Pi's estimate before the notice), `unit` (`"tokens"`), `warning` (`soft` when `model-soft` and `tokens >= warnAtTokens`, else `none`). Not proof that the provider received it. |
| `context-labels-skipped` | A request went out unlabelled | `reason`: `initial-missing`, `projection-length`, `projection-content`, `selectable-entry-shape`, `unsupported-content`, `label-mismatch` or `label-error` |
| `context-collapse` | A `collapse_context` took effect | `targets` (ordered IDs replaced), `holder` (the ID whose place the note takes), `archived` (every ID `retrieve_context` can now reach) |
| `context-cap-compaction` | The cap tried to compact | `tokensBefore` (Pi's estimate when the run settled; on success, Pi's own `tokensBefore`), `capAtTokens`, `firstKeptEntryId` (Pi's, from the result; `null` on failure), `outcome` (`completed`, `failed` or `aborted`), `error` (text, only when not completed) |

Collapses also write Pi's `context_edit` entries, and a cap compaction writes Pi's own `compaction` entry just before `context-cap-compaction`.

## Experiment results

An earlier version of this extension was tested on ten Terminal-Bench 2.1 tasks: letting the model choose when to summarize usually cost less, and did not consistently solve more tasks. Those runs measured request size in local units on a route that no longer exists, so they describe the study versions, not this release. See [the results](docs/study-results.md). The idea draws on [*Letting Models Manage Their Own Context*](https://arxiv.org/abs/2611.34147); this is a Pi experiment recreating the approach, not a replication.

## Compatibility and development

Tested with **Pi 1.8.0 and 1.9.1**. From a trusted checkout, load your changes with `pi -e ./context.ts --compaction-strategy model`. Extensions run with your Pi process's permissions. Shortening what the model sees is **not** deleting or redacting the original session.

To run the offline tests, use Node 22+ and point `PI_PACKAGE_DIR` at a Pi 1.8 or 1.9 package (the tests refuse other versions). They drive real Pi against in-process fake providers of two API kinds, OpenAI chat completions and Anthropic messages, and call no network:

```sh
PI_PACKAGE_DIR=/path/to/node_modules/@earendil-works/pi-coding-agent npm test
```
