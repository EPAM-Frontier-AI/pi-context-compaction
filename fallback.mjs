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

// Protected newest active group: the newest assistant call batch and every event after it, so all of its results and any
// later projected non-tool message are kept. With no tool batch, only the last event is protected. The initial instruction
// is protected separately by oldestEviction; the retained-ten rule is not used.
export function newestActiveGroupSize(projectedEntries) {
  const visible = projectedEntries.filter(e => e?.sourceEntry?.id && Array.isArray(e.messages) && e.messages.length);
  if (!visible.length) return 0;
  const owner = visible.findLastIndex(e => e.messages[0]?.role === 'assistant' && Array.isArray(e.messages[0].content) &&
    e.messages[0].content.some(c => c.type === 'toolCall'));
  return owner < 0 ? 1 : visible.length - owner;
}

// Strict native pairing check on the projection that a capped request would dispatch. Any duplicate or missing id,
// unanswered call or orphan result makes the projection unsafe; it is refused rather than sent or left to later checks.
export function pairingProblem(projectedEntries) {
  const calls = new Set(), answers = new Set();
  for (const entry of projectedEntries) {
    for (const m of entry.messages ?? []) {
      if (m.role === 'assistant' && Array.isArray(m.content)) for (const c of m.content) if (c.type === 'toolCall') {
        if (!c.id) return 'missing-id';
        if (calls.has(c.id)) return 'duplicate-call';
        calls.add(c.id);
      }
      if (m.role === 'toolResult') {
        if (!m.toolCallId) return 'missing-id';
        if (answers.has(m.toolCallId)) return 'duplicate-result';
        answers.add(m.toolCallId);
      }
    }
  }
  for (const id of answers) if (!calls.has(id)) return 'orphan-result';
  for (const id of calls) if (!answers.has(id)) return 'unanswered-call';
  return null;
}
