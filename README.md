# Pi context compaction

Experimental extension for **Pi 1.7.0**. The unified `context.ts` entry point offers selective context tools, automatic compaction and an optional shared local-budget guard. See [strategy configuration and commissioning limits](GUARD-STATUS.md). The preserved v1 `index.ts` provides the timing-only `compact_context` tool described below; other Pi releases have not been verified.

**Private commissioning pin:** `055eeb5e33ff68bf916fbb223691b7b15efeb4b1` in the [private repository](https://github.com/EPAM-Frontier-AI/pi-context-compaction). The commissioning candidate is local; this documentation update does not publish it. Native Harbor diagnostics exercised Luna's selective collapse, retrieval and bounded fallback, and DeepSeek Flash's automatic summaries. A subsequent provider HTTP 429 on the DeepSeek diagnostic is a rate limit, not a policy grade; these hinted diagnostics are not a score comparison.

The enforced budget counts deterministic **local units** from the outgoing request; it is not a provider-token or billing cap. Record provider usage and summary costs separately. Live diagnostics are narrow mechanism evidence, not a general reliability guarantee.

## v1 timing-only behavior

Set `PI_CONTEXT_MODE=model` and Pi's effective `compaction.enabled=false` for the model-triggered condition. The tool must be the **only** tool call in the assistant response; mixed or nested calls are rejected so the model can retry it alone. Pi finishes that tool batch, settles the run, then the extension awaits native `ctx.compact()` before scheduling a continuation. A successful native summary is a normal Pi compaction entry, with usage when Pi records it; failures are reported to the model on continuation. Duplicate pending requests are not scheduled twice. An aborted run or aborted compaction is not restarted by this extension. If other queued work prevents the run from settling, compaction waits; it is not an immediate tool result or a hard timing guarantee.

Model mode does not turn off automatic compaction itself: the operator must set it in Pi settings. The extension records effective mode, warning threshold, and the automatic-compaction flag in a `context-compaction-config` session entry, logs a configuration error on stderr, and refuses the tool if automatic compaction is enabled. Verify the record and extension load before interpreting a run; extension loading failures can otherwise leave Pi running without this behavior. In Pi 1.7.0, `enabled=false` disables both threshold auto-compaction **and native overflow/length compact-and-retry recovery**. It does not prevent provider overflow or prevent a human's manual compaction.

Set `PI_CONTEXT_MODE=auto` for the native automatic condition: no model tool is registered, and Pi's settings determine automatic compaction and recovery. No provider, model, thinking, or model-specific Pi compaction setting is changed by the extension; native model switching and model-specific overrides continue to apply. Set the desired effective `compaction.enabled=true` for this condition.

Both modes offer the same optional model-visible warning: `PI_CONTEXT_WARNING_TOKENS=8000` inserts a short message once when Pi's current estimated usage reaches 8,000 tokens. It rearms when usage falls below the threshold or the selected model changes; `0` (the default) disables it. It is not a compaction trigger. Pi's estimate uses reported usage and estimated trailing messages, not an exact serialized-request token count. A warning on a final turn does not itself force another model call. Invalid mode or threshold makes the extension fail to load. Repeated warnings and mode choices can affect model behavior; keep the warning configuration the same when comparing conditions.

## v1 loading and testing

Use a trusted, pinned checkout. Load `index.ts` by an absolute path in the Pi agent directory's `settings.json`, or for a one-off invocation use `pi -e /absolute/path/index.ts`. Extensions execute with the agent's permissions and can see its context. Remove the extension path or use `--no-extensions` to opt out (do not also pass `-e`). No `npm install` is needed: Pi supplies TypeBox and its own extension API.

Example isolated model-mode `settings.json`:

```json
{
  "extensions": ["/opt/pi-context/index.ts"],
  "compaction": { "enabled": false, "keepRecentTokens": 2000 },
  "cacheWarming": "off"
}
```

The 2,000-token retention is an example, not a required benchmark condition. If retained history covers the whole session, Pi reports `Nothing to compact`; e.g. the native default 20,000 retained tokens can be larger than an 8,000-token warning. The compactor may make one or more paid summary requests, and a smaller follow-up is not guaranteed. Choose and record retention and retry settings explicitly for an experiment.

Run deterministic offline checks against an already installed Pi 1.7.0 and Node 22+:

```sh
export PI_PACKAGE_DIR=/absolute/path/to/node_modules/@earendil-works/pi-coding-agent
npm test
```

The tests validate the installed package's version, load this extension using Pi, and launch the real Pi CLI in `--print --mode json` with an **in-process scripted provider** that makes no network calls. They check a sibling-call rejection, native summary ordering and continued task request in success/failure cases. Abort and compaction-cancellation paths are covered only by simulated handler calls, not real Pi cancellation. Queued steering and follow-up while a request is pending are unverified. These tests are not an inference or Harbor integration proof.

## v1 native Harbor 0.27.0 sketch

This is an unverified provisioning recipe, not authorization to launch. Pin the extension to a committed revision and hash the exact extension and settings files. Stage `settings.json` and `index.ts` in separate host-readable immutable files, without credentials or private materials. Supply credentials through the normal Harbor/EF environment, not these files. Each Docker trial has its own writable `/tmp/pi-config`; only the two inputs below are host bind-mounted read-only. The host inputs are shared, not independent mutable trial state. Verify permissions, effective settings, version, load and mounted content in the actual trial. No task, image or verifier change is implied.

```yaml
n_attempts: 1
n_concurrent_trials: 1
retry:
  max_retries: 0
environment:
  type: docker
  mounts:
    - type: bind
      source: /ABSOLUTE/PINNED/settings.json
      target: /tmp/pi-config/settings.json
      read_only: true
    - type: bind
      source: /ABSOLUTE/PINNED/index.ts
      target: /opt/pi-context/index.ts
      read_only: true
agents:
  - import_path: harbor.agents.installed.pi:Pi
    model_name: openrouter/openai/gpt-6-luna
    env:
      PI_CODING_AGENT_DIR: /tmp/pi-config
      PI_CONTEXT_MODE: model
      PI_CONTEXT_WARNING_TOKENS: '8000'
    kwargs:
      version: 1.7.0
      reasoning_effort: medium
datasets:
  - name: terminal-bench/terminal-bench-2-1
    ref: 'sha256:7d7bdc1cbedad549fc1140404bd4dc45e5fd0ea7c4186773687d177ad3a0699a'
    task_names: [terminal-bench/custom-memory-heap-crash]
```

For an integration-only smoke, the owner may append a one-time instruction to call `compact_context` alone after the warning, then finish the stock task. Do not mix that hint into a measured comparison. The selected task and verifier remain unchanged. The stock Harbor Pi agent overrides `PI_CODING_AGENT_DIR` for custom endpoints or MCP; this sketch assumes neither. EF's `PinnedPi` also replaces that directory, so select the explicit native class shown. Harbor's own generic Pi `config` and arbitrary `--extension` kwargs are not supported. Harbor normally installs the requested Pi version; check the actual executable and path. An isolated config directory does not guarantee a task's project settings cannot override agent settings; verify effective settings and trust.

Preserve private trial evidence. Record the runner and dataset/task identities, resolved model/route and reasoning, Pi version, extension revision/hash, settings, tool call, native compaction entry/summary usage and cost, smaller subsequent **per-request** evidence, continuation and stock verifier result. Requested configuration is not observed execution; a script or static recipe is not a runtime proof.
