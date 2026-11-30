// Plan a native compaction around an exact, pairing-safe event boundary.
export function planAutoCompaction(projectedEntries, initialUserId, keepRecentEvents) {
  if (!Number.isSafeInteger(keepRecentEvents) || keepRecentEvents < 1) throw new Error('Auto compaction requires recent events');
  const visible = projectedEntries.filter(e => e?.sourceEntry?.id && Array.isArray(e.messages) && e.messages.length);
  const events = visible.filter(e => e.sourceEntry.type === 'custom_message' ||
    (e.sourceEntry.type === 'message' && ['user', 'assistant', 'toolResult'].includes(e.messages[0]?.role)));
  if (events.length <= keepRecentEvents) return null;
  let cutoff = events.length - keepRecentEvents;
  const owners = new Map(), answers = new Map();
  for (let i = 0; i < events.length; i++) {
    const m = events[i].messages[0];
    if (m?.role === 'assistant' && Array.isArray(m.content)) for (const c of m.content) if (c.type === 'toolCall') {
      if (!c.id || owners.has(c.id)) throw new Error('Ambiguous auto-compaction tool call');
      owners.set(c.id, i);
    }
    if (m?.role === 'toolResult') {
      if (!m.toolCallId || answers.has(m.toolCallId)) throw new Error('Ambiguous auto-compaction tool result');
      answers.set(m.toolCallId, i);
    }
  }
  for (const [id, index] of answers) {
    const owner = owners.get(id);
    if (owner === undefined) throw new Error('Auto-compaction tool result has no call');
    if (index >= cutoff && owner < cutoff) cutoff = owner;
  }
  for (const [id, owner] of owners) {
    const answer = answers.get(id);
    if (answer === undefined) throw new Error('Auto-compaction tool call has no result');
    if (owner < cutoff && answer >= cutoff) throw new Error('Auto-compaction would split a tool batch');
  }
  const firstKept = events[cutoff];
  if (!firstKept) return null;
  const visibleCut = visible.findIndex(e => e.sourceEntry.id === firstKept.sourceEntry.id);
  const prefix = visible.slice(0, visibleCut).filter(e => e.sourceEntry.id !== initialUserId && e.messages.some(m => m.role !== 'system'));
  if (!prefix.length) return null;
  return { firstKeptEntryId: firstKept.sourceEntry.id, prefix, retained: events.slice(cutoff).map(e => e.sourceEntry.id) };
}
