# What happens to earlier messages?

A message can be **on disk** without being **in the next model request**. After a summary replaces it, whether the model can get it back depends on the harness, the tools available and which part of the history was summarized.

| Harness | What can get back to the original? |
|---|---|
| **Stock Pi (1.7.0)** | The model normally gets the latest summary plus the retained messages, not the whole transcript. In a saved session, a person can navigate with `/tree` or inspect the local session file; an RPC client can request `get_entries`, which includes pre-compaction entries. These are not built-in model recall tools. Ordinary filesystem tools could read a discoverable transcript if permissions allow. Ephemeral sessions need not leave one on disk. |
| **Pi with this extension** | `retrieve_context(id)` returns a previously collapsed event on the current branch. It checks for a `context-collapse` record, so knowing the ID of an arbitrary old message is **not** enough. Messages removed only by native Pi summarization or budget eviction do not become retrievable through this tool. |
| **Cursor** | Cursor describes giving its agent a **reference to a searchable history file** after automatic or manual summarization. The agent can search for missing details without first knowing a message ID. This is the vendor’s description, not a measured recall rate. |
| **Claude Code** | Anthropic says messages summarized through its rewind menu stay in the local transcript and Claude can reference the details. Resuming a compacted session loads the summary and retained/later messages, **not** the entire earlier transcript. Its docs don’t specify a model-callable lookup by event ID or promise that any particular detail will be recovered. |

## Can the two Pi mechanisms clash?

`collapse_context` changes what Pi will send on the **next** turn; it doesn’t append a native compaction checkpoint. Pi’s own summarizer works from that edited conversation. It can therefore summarize **the model’s note** a second time without seeing the original compiler output. If that later summary drops the list of archived IDs, the originals still exist on the branch, but the model may no longer know what ID to request. There is no archive search tool to compensate.

- **`model` / `model-soft`:** native auto-compaction can stay on. The two mechanisms can coexist, but the extension doesn’t guarantee ID hints survive later summaries. Our 480 generous-window trials recorded no native summaries, so they did not test that interaction.
- **`model-hard` / `auto-hard`:** the guard requires stock automatic compaction to be off. In `model-hard` the model can collapse a range; in `auto-hard` the extension triggers Pi’s native summary helper instead. Manual compaction is still possible and uses the capped summary hook. Neither a native summary nor automatic eviction creates a selective archive.
- **`off` / legacy `timing`:** `off` adds no compaction tools. In legacy model-timed mode, `compact_context()` requests Pi’s native summarizer and requires stock automatic compaction to be off. It doesn’t create retrievable ranges.

**What we checked:** In an offline Pi 1.7.0 in-memory session, we applied the same context edits as a selective collapse. Native compaction preparation saw the note, not the archived text. Adding a checkpoint without the IDs removed them from the next model request while the original entry and archive record remained on the branch. This checks the storage and request behaviour; it does not show that a model will remember an ID or that every combination of extensions works.

**Sources:** Pi’s [compaction guide](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/compaction.md), [sessions](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/sessions.md) and [RPC `get_entries`](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/rpc-commands.md#get_entries); our [selective tools](../selective.ts) and [capped summary hook](../auto.ts); Cursor’s [Dynamic context discovery, §2](https://cursor.com/blog/dynamic-context-discovery); Claude Code’s [checkpointing](https://code.claude.com/docs/en/checkpointing) and [sessions](https://code.claude.com/docs/en/sessions). Vendor documentation describes capabilities, not how often models use them.
