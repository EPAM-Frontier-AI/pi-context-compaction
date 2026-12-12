// Validate a contiguous, branch-local projected range before proposing any edits.
export function selectRange(projectedEntries, startId, endId, initialUserId) {
  const visible = projectedEntries.filter(e => e?.sourceEntry?.id && Array.isArray(e.messages) && e.messages.length);
  let start = visible.findIndex(e => e.sourceEntry.id === startId);
  const end = visible.findIndex(e => e.sourceEntry.id === endId);
  if (start < 0 || end < start) throw new Error('Range IDs must identify an ordered active context range');
  // Only user, custom and tool-result messages carry a label, so only they can bound a range; the model's own turns between them are covered.
  const labelled = i => visible[i].sourceEntry.type === 'custom_message' || ['user', 'toolResult'].includes(visible[i].messages[0]?.role);
  if (!labelled(start) || !labelled(end)) throw new Error('Range endpoints must be labelled messages (the model\'s own turns have no ID; name the messages around them)');
  // A tool result at the start brings the turn that made the call, so a call and its result are never split.
  const first = visible[start].messages[0];
  if (first?.role === 'toolResult') {
    const owner = visible.findIndex(e => e.messages[0]?.role === 'assistant' && Array.isArray(e.messages[0].content) && e.messages[0].content.some(c => c.type === 'toolCall' && c.id === first.toolCallId));
    if (owner >= 0 && owner < start) start = owner;
  }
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
      throw new Error('Range must preserve complete tool call/result pairs: if a turn made several calls, end the range at its last result');
    }
  }
  for (const [id, result] of results) if (selected.has(result) && !calls.has(id)) throw new Error('Tool result has no matching call');
  return chosen.map(e => e.sourceEntry.id);
}
