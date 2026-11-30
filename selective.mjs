export function catalogPage(projectedEntries, beforeId, limit = 80) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 120) throw new Error('Invalid catalog page size');
  const visible = projectedEntries.filter(e => e?.sourceEntry?.id && Array.isArray(e.messages) && e.messages.length);
  const end = beforeId === undefined ? visible.length : visible.findIndex(e => e.sourceEntry.id === beforeId);
  if (end < 0) throw new Error('Catalog cursor is not in active context');
  const start = Math.max(0, end - limit);
  return { items: visible.slice(start, end), nextBefore: start > 0 ? visible[start].sourceEntry.id : null };
}

// Validate a contiguous, branch-local projected range before proposing any edits.
export function selectRange(projectedEntries, startId, endId, initialUserId) {
  const visible = projectedEntries.filter(e => e?.sourceEntry?.id && Array.isArray(e.messages) && e.messages.length);
  const start = visible.findIndex(e => e.sourceEntry.id === startId);
  const end = visible.findIndex(e => e.sourceEntry.id === endId);
  if (start < 0 || end < start) throw new Error('Range IDs must identify an ordered active context range');
  const chosen = visible.slice(start, end + 1);
  for (const e of chosen) {
    const source = e.sourceEntry;
    if (source.id === initialUserId) throw new Error('The initial instruction must remain in context');
    const role = e.messages[0]?.role;
    if (!(source.type === 'custom_message' || (source.type === 'message' && ['user', 'assistant', 'toolResult'].includes(role)))) {
      throw new Error('Range contains a non-editable event');
    }
  }
  const selected = new Set(chosen.map(e => e.sourceEntry.id));
  const calls = new Map(), results = new Map();
  for (const e of visible) {
    const m = e.messages[0];
    if (m?.role === 'assistant' && Array.isArray(m.content)) for (const c of m.content) if (c.type === 'toolCall') {
      if (!c.id || calls.has(c.id)) throw new Error('Ambiguous tool call');
      calls.set(c.id, e.sourceEntry.id);
    }
    if (m?.role === 'toolResult') {
      if (!m.toolCallId || results.has(m.toolCallId)) throw new Error('Ambiguous tool result');
      results.set(m.toolCallId, e.sourceEntry.id);
    }
  }
  for (const [id, owner] of calls) {
    const result = results.get(id);
    if ((selected.has(owner) || (result && selected.has(result))) && (!result || selected.has(owner) !== selected.has(result))) {
      throw new Error('Range must preserve complete tool call/result pairs');
    }
  }
  for (const [id, result] of results) if (selected.has(result) && !calls.has(id)) throw new Error('Tool result has no matching call');
  return chosen.map(e => e.sourceEntry.id);
}
