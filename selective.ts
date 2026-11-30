import { Type } from 'typebox';
import { truncateHead } from '@earendil-works/pi-coding-agent';
import { selectRange } from './selective.mjs';
import { AmbiguousContextMapping, labelContext, snapshotOf } from './labels.mjs';

// Register only for model-driven strategies, after configuration is resolved.
// Exposes exactly collapse_context and retrieve_context. Selectable events are labelled inline with their
// session entry IDs for this request only; a mapping that cannot be proven aborts the run before dispatch.
export function registerSelective(pi, control) {
  // Static, condition-specific timing guidance: only the hard arm names the 85% budget point.
  const hardValues = control?.getConfig?.()?.values;
  const hard = hardValues?.strategy === 'model-hard';
  let pending;
  let expectedSnapshot;
  // The summary takes the place of the first selected event. Its header lists every archived ID, including the holder's
  // own original and any archive a reused summary carried, so retrieve_context can still reach each one.
  const archiveOf = (branch, id) => branch.findLast(e => e.type === 'custom' && e.customType === 'context-collapse' && e.data?.holder === id)?.data?.archived ?? [];
  let blocked = false;
  // Pi swallows hook exceptions, so abort first; the diagnostic write must not decide whether dispatch stops.
  const block = (ctx, reason) => {
    blocked = true;
    ctx.abort();
    try { pi.appendEntry('context-dispatch-blocked', { reason }); } catch { /* the abort above already stops dispatch */ }
  };
  pi.registerTool({
    name: 'collapse_context', label: 'Collapse context',
    description: 'Replace an ordered range of active event IDs with your own concise summary. The summary takes the place of the first selected event; the other selected events are omitted, and their IDs are listed with the summary. Event IDs appear as [id:…] on selectable messages; the initial instruction is protected and has no ID. Keep whole tool call/result pairs. Context estimates are snapshots from each request attempt; treat only the newest notice as the latest available estimate.' + (hard ? ` Consider collapsing only once context usage reaches about 85% of the ${hardValues.budgetTokens} local-unit budget.` : ''),
    parameters: Type.Object({ start_id: Type.String(), end_id: Type.String(), summary: Type.String({ minLength: 1, maxLength: 8000 }) }),
    executionMode: 'sequential',
    async execute(_id, params, signal, _update, ctx) {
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
    },
  });
  pi.registerTool({
    name: 'retrieve_context', label: 'Retrieve context', description: 'Retrieve an archived event by its ID from this branch after it was collapsed. Archived IDs appear in collapsed summaries as [archived ids: …].',
    parameters: Type.Object({ id: Type.String() }),
    async execute(_id, params, _signal, _update, ctx) {
      const branch = ctx.sessionManager.getBranch();
      const archived = branch.some(e => e.type === 'custom' && e.customType === 'context-collapse' && e.data?.targets?.includes(params.id));
      const entry = archived ? branch.find(e => e.id === params.id) : undefined;
      if (!entry) throw new Error('Archived event not found on the active branch');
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
    },
  });
  // Label only this request's copy. The session projection is the source; any mismatch blocks dispatch.
  pi.on('context', (event, ctx) => {
    expectedSnapshot = undefined; blocked = false;
    try {
      const initial = ctx.sessionManager.getBranch().find(e => e.type === 'message' && e.message.role === 'user');
      const labelled = labelContext(event.messages, ctx.sessionManager.buildSessionProjection().entries, initial?.id);
      expectedSnapshot = labelled.snapshot;
      if (labelled.positions.length) return { messages: labelled.messages };
    } catch (error) {
      block(ctx, error instanceof AmbiguousContextMapping ? error.message : 'label-error');
    }
  });
  // Scope: this compares the exact labelled snapshot (label bytes and full message contents) with what this hook
  // receives. It covers changes made by context handlers and by context_with_system handlers that Pi runs before
  // this one. It does not cover handlers Pi runs after this hook, or before_provider_request handlers, and the
  // hard guard counts request size only, not label semantics.
  pi.on('context_with_system', (event, ctx) => {
    if (blocked) { ctx.abort(); return; }
    // Every failure path blocks explicitly: a throw here would otherwise be swallowed and the request dispatched.
    let snapshot;
    try { snapshot = snapshotOf(event.messages); }
    catch { block(ctx, 'label-error'); return; }
    if (snapshot !== expectedSnapshot) block(ctx, 'label-mismatch');
  });
  pi.on('turn_end', (event) => {
    if (!pending) return;
    const request = pending; pending = undefined;
    if (event.outcome !== 'completed') return;
    const header = request.archived.length ? `[archived ids: ${request.archived.join(', ')}]\n` : '';
    return { entries: [...event.entries,
      { type: 'context_edit', targetId: request.holder, replacement: { content: `${header}${request.summary}` } },
      ...request.targets.slice(1).map(targetId => ({ type: 'context_edit', targetId, replacement: null })),
      { type: 'custom', customType: 'context-collapse', data: { targets: request.targets, holder: request.holder, archived: request.archived } }] };
  });
}
