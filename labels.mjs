// Inline, selectable event labels for selective strategies (Pi-specific projection; not part of the paper's API).
// Labels are text blocks added to a request-only copy of the context. Raw session entries are never changed.
// The request copy is compared with an exact snapshot (label bytes and full message contents) at the extension's
// context_with_system hook. That covers changes made before that hook, not handlers Pi runs after it (see selective.ts).

export class AmbiguousContextMapping extends Error {}

const fail = (reason) => { throw new AmbiguousContextMapping(reason); };

// Pi's OpenAI-completions serializer replays an assistant turn only with nonempty text or tool calls, so only those
// turns are selectable. Thinking-only turns and failed or aborted attempts stay unlabelled, so no label makes them visible.
function hasReplayableContent(message) {
  if (message.role !== 'assistant') return true;
  if (message.stopReason === 'error' || message.stopReason === 'aborted') return false;
  return Array.isArray(message.content) && message.content.some(part =>
    (part.type === 'text' && part.text.trim().length > 0) || part.type === 'toolCall');
}

function isSelectable(entry, message) {
  const source = entry.sourceEntry;
  if (!hasReplayableContent(message)) return false;
  return source.type === 'custom_message' || (source.type === 'message' && ['user', 'assistant', 'toolResult'].includes(message.role));
}

// Projected, request-order, non-system messages, each with its selectable entry ID (or null) and its session entry ID.
// The protected initial instruction is never selectable (selectRange rejects it), so it gets no label.
export function projectedContext(projectionEntries, initialUserId) {
  const out = [];
  for (const entry of projectionEntries) {
    const messages = entry.messages.filter(message => message.role !== 'system');
    if (!messages.length) continue;
    const selectable = messages.length === 1 && isSelectable(entry, messages[0]) && entry.sourceEntry.id !== initialUserId;
    if (messages.length > 1 && messages.some(message => isSelectable(entry, message))) fail('selectable-entry-shape');
    for (const message of messages) out.push({ message, id: selectable ? entry.sourceEntry.id : null, entryId: messages.length === 1 ? entry.sourceEntry.id : null });
  }
  return out;
}

function labelMessage(message, id) {
  // Newline keeps labels apart from text that providers concatenate without separators.
  const block = { type: 'text', text: `[id:${id}]\n` };
  const content = typeof message.content === 'string' ? [{ type: 'text', text: message.content }] : message.content;
  if (!Array.isArray(content)) fail('unsupported-content');
  // Original blocks keep their identity, order, signatures, tool call/result IDs and image data.
  return { ...message, content: [block, ...content] };
}

// Exact, value-based snapshot of the non-system request messages: label bytes, roles, order and all content.
export function snapshotOf(messages) {
  return JSON.stringify(messages.filter(message => message.role !== 'system'));
}

// Removes the leading label block (a text block that is exactly `[id:…]\n`) from every message, shallowly: it must work
// on a request that could not be serialized. Used when a request cannot be proven to match the session projection, so
// it is sent unlabelled rather than stopped.
const LABEL_BLOCK = /^\[id:[^\]\r\n]+\]\n$/;
export function stripLabels(messages) {
  return messages.map(message => {
    const first = Array.isArray(message?.content) ? message.content[0] : undefined;
    return first?.type === 'text' && typeof first.text === 'string' && LABEL_BLOCK.test(first.text)
      ? { ...message, content: message.content.slice(1) } : message;
  });
}

// Returns labelled non-system messages, the expected label positions, and the snapshot to verify later.
// Throws AmbiguousContextMapping when the context cannot be proven to match the session projection.
export function labelContext(eventMessages, projectionEntries, initialUserId) {
  if (initialUserId === undefined) fail('initial-missing');
  const expected = projectedContext(projectionEntries, initialUserId);
  const visible = eventMessages.filter(message => message.role !== 'system');
  if (visible.length !== expected.length) fail('projection-length');
  for (let i = 0; i < visible.length; i++) {
    if (JSON.stringify(visible[i]) !== JSON.stringify(expected[i].message)) fail('projection-content');
  }
  const messages = visible.map((message, i) => expected[i].id === null ? message : labelMessage(message, expected[i].id));
  const positions = expected.flatMap((entry, index) => entry.id === null ? [] : [{ index, id: entry.id }]);
  return { messages, positions, entryIds: expected.map(entry => entry.entryId), snapshot: snapshotOf(messages) };
}
