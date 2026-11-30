// Choose one complete oldest eligible event group. Pi persists the edits; originals remain in the session.
export function oldestEviction(projectedEntries, initialUserId, keepRecentEvents) {
  const visible = projectedEntries.filter(e => e?.sourceEntry?.id && Array.isArray(e.messages) && e.messages.length);
  const eligible = visible.slice(0, Math.max(0, visible.length - keepRecentEvents));
  const eligibleIds = new Set(eligible.map(e => e.sourceEntry.id));
  for (const e of eligible) {
    const source = e.sourceEntry;
    if (source.id === initialUserId) continue;
    if (source.type === 'custom_message') return [source.id];
    if (source.type !== 'message') continue;
    const message = e.messages[0];
    if (!message || message.role === 'system' || message.role === 'toolResult') continue;
    if (message.role === 'assistant') {
      const calls = Array.isArray(message.content) ? message.content.filter(c => c.type === 'toolCall') : [];
      if (calls.length) {
        const ids = calls.map(c => c.id);
        if (new Set(ids).size !== ids.length) continue;
        const results = visible.filter(x => x.messages[0]?.role === 'toolResult' && ids.includes(x.messages[0].toolCallId));
        if (results.length !== ids.length || results.some(x => !eligibleIds.has(x.sourceEntry.id)) ||
            new Set(results.map(x => x.messages[0].toolCallId)).size !== ids.length) continue;
        return [source.id, ...results.map(x => x.sourceEntry.id)];
      }
    }
    if (message.role === 'user' || message.role === 'assistant' || message.role === 'custom') return [source.id];
  }
  return null;
}
