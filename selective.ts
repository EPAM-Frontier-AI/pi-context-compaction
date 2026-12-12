import { Type } from 'typebox';
import { truncateHead } from '@earendil-works/pi-coding-agent';
import { selectRange } from './selective.mjs';
import { AmbiguousContextMapping, labelContext, snapshotOf, stripCopiedLabels, stripLabels } from './labels.mjs';
import { createMeter, stripMeter } from './meter.mjs';
import { stamp } from './schema.mjs';
import { shorten } from './eventlog.mjs';

// Register only for model-driven strategies, after configuration is resolved.
// Exposes exactly collapse_context and retrieve_context. Selectable events are labelled inline with their
// session entry IDs for this request only, and the final message carries a neutral meter notice in Pi's tokens. A mapping
// that cannot be proven does not stop the run: that request goes out unlabelled (and without a notice), a
// `context-labels-skipped` entry records why, and the next request tries again.
export function registerSelective(pi, control) {
  const meter = createMeter();
  // The extension stays loaded when a later session (/new, /resume, another repository) resolves to `off`.
  const active = () => ['model', 'model-soft'].includes(control.getConfig()?.values.strategy);
  let pending;
  let expectedSnapshot;
  // The summary takes the place of the first selected event. Its header lists every archived ID, including the holder's
  // own original and any archive a reused summary carried, so retrieve_context can still reach each one.
  const archiveOf = (branch, id) => branch.findLast(e => e.type === 'custom' && e.customType === 'context-collapse' && e.data?.holder === id)?.data?.archived ?? [];
  let skipped = false;
  // A refused tool call is logged as `<tool>-failed`, so the log shows attempts as well as successes. The error still reaches the model.
  const logFailures = (name, run) => async (...args) => {
    try { return await run(...args); }
    catch (error) { control.log?.write(args[4], `${name}-failed`, { error: shorten(error?.message ?? error) }); throw error; }
  };
  // The request goes out unlabelled. The diagnostic entry must never decide whether it does.
  const skip = (reason) => {
    skipped = true;
    expectedSnapshot = undefined;
    try { pi.appendEntry('context-labels-skipped', stamp({ reason })); } catch { /* the entry is diagnostic only */ }
  };
  pi.registerTool({
    name: 'collapse_context', label: 'Collapse context',
    description: 'Replace an ordered range of active event IDs with your own concise summary. The summary takes the place of the first selected event; the other selected events are omitted, and their IDs are listed with the summary. Event IDs appear as [id:…] on user messages, notes and tool results, never on your own replies; give the first and last labelled message of the range, and your own turns between them are included. A tool result at the start brings the turn that made the call. If one turn made several calls, end the range at its last result. The initial instruction is protected and has no ID. The [id:…] labels are added by the plugin, not written by anyone: never write an [id:…] label in your own replies. Context estimates are snapshots from each request attempt; treat only the newest notice as the latest available estimate.',
    parameters: Type.Object({ start_id: Type.String(), end_id: Type.String(), summary: Type.String({ minLength: 1, maxLength: 8000 }) }),
    executionMode: 'sequential',
    execute: logFailures('collapse', async (_id, params, signal, _update, ctx) => {
      if (!active()) throw new Error('Context collapse is not enabled in this session');
      if (signal?.aborted) throw new Error('Collapse cancelled');
      if (pending) throw new Error('A collapse is already pending');
      if (typeof params.summary !== 'string' || !params.summary.trim() || params.summary.length > 8000) throw new Error('Summary must be nonempty and at most 8000 characters');
      const branch = ctx.sessionManager.getBranch();
      const firstUser = branch.find(e => e.type === 'message' && e.message.role === 'user');
      if (!firstUser) throw new Error('Initial user instruction unavailable');
      const targets = selectRange(ctx.sessionManager.buildSessionProjection().entries, params.start_id, params.end_id, firstUser.id);
      const holder = targets[0];
      // Every archived ID stays visible, including the holder's own original and any archive carried from an earlier summary.
      const archived = [...new Set(targets.flatMap(id => [id, ...archiveOf(branch, id)]))];
      pending = { targets, holder, archived, summary: params.summary };
      return { content: [{ type: 'text', text: 'Collapse scheduled for the completed turn.' }], details: { targets, holder } };
    }),
  });
  pi.registerTool({
    name: 'retrieve_context', label: 'Retrieve context', description: 'Retrieve an archived event by its ID from this branch after it was collapsed. Archived IDs appear in collapsed summaries as [archived ids: …].',
    parameters: Type.Object({ id: Type.String() }),
    execute: logFailures('retrieve', async (_id, params, _signal, _update, ctx) => {
      if (!active()) throw new Error('Context retrieval is not enabled in this session');
      const branch = ctx.sessionManager.getBranch();
      const archived = branch.some(e => e.type === 'custom' && e.customType === 'context-collapse' && e.data?.targets?.includes(params.id));
      const entry = archived ? branch.find(e => e.id === params.id) : undefined;
      if (!entry) throw new Error('Archived event not found on the active branch');
      control.log?.write(ctx, 'retrieve', { id: params.id });
      const images = [];
      const text = JSON.stringify(entry, (_key, value) => {
        if (value && typeof value === 'object' && value.type === 'image' && typeof value.data === 'string') {
          images.push(value);
          return { type: 'image', mimeType: value.mimeType, data: '[returned separately]' };
        }
        return value;
      });
      const truncated = truncateHead(text);
      return { content: [{ type: 'text', text: truncated.content + (truncated.truncated ? '\n[Archive text truncated.]' : '') }, ...images],
        details: { id: params.id, truncated: truncated.truncated } };
    }),
  });
  // Label only this request's copy. The session projection is the source; any mismatch sends this request unlabelled.
  pi.on('context', (event, ctx) => {
    expectedSnapshot = undefined; skipped = false;
    if (!active()) return;
    try {
      const initial = ctx.sessionManager.getBranch().find(e => e.type === 'message' && e.message.role === 'user');
      const labelled = labelContext(event.messages, ctx.sessionManager.buildSessionProjection().entries, initial?.id);
      const config = control.getConfig()?.values;
      const tokens = ctx.getContextUsage()?.tokens;
      const { messages, attempt } = meter.apply(labelled.messages, labelled.entryIds, config, tokens ?? null);
      expectedSnapshot = snapshotOf(messages);
      // A recorded attempt is not a delivery claim: a later handler or the transport may still change the request.
      if (attempt) pi.appendEntry('context-meter-attempt', stamp(attempt));
      if (labelled.positions.length || messages.some((message, i) => message !== labelled.messages[i])) return { messages };
    } catch (error) {
      skip(error instanceof AmbiguousContextMapping ? error.message : 'label-error');
      // Unlabelled, but a label the model copied into a reply must not be replayed back to it.
      try {
        const clean = event.messages.map(stripCopiedLabels);
        if (clean.some((message, i) => message !== event.messages[i])) return { messages: clean };
      } catch { /* a request that cannot be inspected goes out as it is */ }
    }
  });
  // Scope: this compares the exact labelled snapshot (label bytes and full message contents) with what this hook
  // receives. It covers changes made by context handlers and by context_with_system handlers that Pi runs before
  // this one. It does not cover handlers Pi runs after this hook, or before_provider_request handlers, and the
  // notice text is not checked for meaning. A mismatch removes our labels and notice and sends the request.
  pi.on('context_with_system', (event) => {
    if (skipped || !active()) return;
    let snapshot;
    try { snapshot = snapshotOf(event.messages); }
    catch { skip('label-error'); return { messages: stripMeter(stripLabels(event.messages)) }; }
    if (snapshot !== expectedSnapshot) { skip('label-mismatch'); return { messages: stripMeter(stripLabels(event.messages)) }; }
  });
  pi.on('turn_end', (event, ctx) => {
    if (!pending) return;
    const request = pending; pending = undefined;
    if (event.outcome !== 'completed') { control.log?.write(ctx, 'collapse-failed', { error: `turn ${event.outcome}; the collapse was not applied` }); return; }
    control.log?.write(ctx, 'collapse', { targets: request.targets.length, tokens: ctx?.getContextUsage?.()?.tokens ?? null });
    const header = request.archived.length ? `[archived ids: ${request.archived.join(', ')}]\n` : '';
    return { entries: [...event.entries,
      { type: 'context_edit', targetId: request.holder, replacement: { content: `${header}${request.summary}` } },
      ...request.targets.slice(1).map(targetId => ({ type: 'context_edit', targetId, replacement: null })),
      { type: 'custom', customType: 'context-collapse', data: stamp({ targets: request.targets, holder: request.holder, archived: request.archived }) }] };
  });
  return { reset() { meter.reset(); } };
}
