import { Type } from 'typebox';
import { truncateHead } from '@earendil-works/pi-coding-agent';
import { catalogPage, selectRange } from './selective.mjs';

// Register only for model-driven strategies, after configuration is resolved.
export function registerSelective(pi) {
  let pending;
  pi.registerTool({
    name: 'context_catalog', label: 'Context catalog', description: 'List active context event IDs and approximate current context usage.',
    parameters: Type.Object({ before_id: Type.Optional(Type.String()), limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 120 })) }),
    async execute(_id, params, _signal, _update, ctx) {
      const page = catalogPage(ctx.sessionManager.buildSessionProjection().entries, params.before_id, params.limit ?? 80);
      const events = page.items.map(e => {
        const m = e.messages[0];
        const text = typeof m.content === 'string' ? m.content : Array.isArray(m.content)
          ? m.content.filter(x => x.type === 'text').map(x => x.text).join(' ') : '';
        return { id: e.sourceEntry.id, role: m.role, preview: text.slice(0, 120),
          ...(m.role === 'assistant' ? { toolCalls: m.content.filter(x => x.type === 'toolCall').map(x => x.id) } : {}),
          ...(m.role === 'toolResult' ? { toolCallId: m.toolCallId } : {}) };
      });
      return { content: [{ type: 'text', text: JSON.stringify({ usage: ctx.getContextUsage(), events, nextBefore: page.nextBefore }) }], details: {} };
    },
  });
  pi.registerTool({
    name: 'collapse_context', label: 'Collapse context',
    description: 'Replace an ordered range of active event IDs with your own concise summary. Keep the initial instruction and whole tool call/result pairs.',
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
      pending = { targets, summary: params.summary };
      return { content: [{ type: 'text', text: 'Collapse scheduled for the completed turn.' }], details: { targets } };
    },
  });
  pi.registerTool({
    name: 'retrieve_context', label: 'Retrieve context', description: 'Retrieve an event by ID from this branch after it was collapsed.',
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
  pi.on('turn_end', (event) => {
    if (!pending) return;
    const request = pending; pending = undefined;
    if (event.outcome !== 'completed') return;
    return { entries: [...event.entries,
      ...request.targets.map(targetId => ({ type: 'context_edit', targetId, replacement: null })),
      { type: 'custom_message', customType: 'context-collapse-summary', content: request.summary, display: false },
      { type: 'custom', customType: 'context-collapse', data: { targets: request.targets } }] };
  });
}
