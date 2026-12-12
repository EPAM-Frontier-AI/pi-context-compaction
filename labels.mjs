// Inline, selectable event labels for selective strategies (Pi-specific projection; not part of the paper's API).
// Labels are text blocks added to a request-only copy of the context. Raw session entries are never changed.
// The request copy is compared with an exact snapshot (label bytes and full message contents) at the extension's
// context_with_system hook. That covers changes made before that hook, not handlers Pi runs after it (see selective.ts).

export class AmbiguousContextMapping extends Error {}

const fail = (reason) => { throw new AmbiguousContextMapping(reason); };

// Only user, custom and tool-result messages are selectable and labelled. The model's own turns are never labelled: a model that sees
// its past replies begin with `[id:…]` learns to write them (seen live: replies that opened with a label, and a column of bare labels
// until the run was aborted). NVIDIA's NOOA formatter does the same: assistant events pass through unwrapped. A range still covers the
// model's turns between its labelled endpoints (selective.mjs).
function isSelectable(entry, message) {
  const source = entry.sourceEntry;
  return source.type === 'custom_message' || (source.type === 'message' && ['user', 'toolResult'].includes(message.role));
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

// A label the model copied into its own reply. Removed from the request copy only (the session keeps the original), and only whole label
// tokens: alone on a line, or at the start or end of the text. A mention in the middle of prose stays.
const TOKEN = String.raw`\[id:[^\]\s]+\]`;
const ONLY_LABELS_LINE = new RegExp(String.raw`^[ \t]*${TOKEN}(?:[ \t]*${TOKEN})*[ \t]*(?:\r?\n|$)`, 'gm');
const LEADING = new RegExp(String.raw`^\s*(?:${TOKEN}[ \t]*)+`);
const TRAILING = new RegExp(String.raw`(?:[ \t]*${TOKEN})+\s*$`);
export function withoutCopiedLabels(text) {
  if (!text.includes('[id:')) return text;
  const stripped = text.replace(ONLY_LABELS_LINE, '').replace(LEADING, '').replace(TRAILING, '');
  return stripped === text ? text : stripped.replace(/\s+$/, '');
}

export function stripCopiedLabels(message) {
  if (message?.role !== 'assistant') return message;
  if (typeof message.content === 'string') {
    const text = withoutCopiedLabels(message.content);
    return text === message.content ? message : { ...message, content: text };
  }
  if (!Array.isArray(message.content)) return message;
  let changed = false;
  const content = [];
  for (const part of message.content) {
    if (part?.type !== 'text' || typeof part.text !== 'string') { content.push(part); continue; }
    const text = withoutCopiedLabels(part.text);
    if (text === part.text) { content.push(part); continue; }
    changed = true;
    if (text.trim()) content.push({ ...part, text });          // a reply that was only labels leaves no empty text block
  }
  return changed ? { ...message, content } : message;
}

// Removes the leading label block (a text block that is exactly `[id:…]\n`) from every message, shallowly: it must work
// on a request that could not be serialized. Used when a request cannot be proven to match the session projection, so
// it is sent unlabelled rather than stopped.
const LABEL_BLOCK = /^\[id:[^\]\r\n]+\]\n$/;
export function stripLabels(messages) {
  return messages.map(message => {
    const first = Array.isArray(message?.content) ? message.content[0] : undefined;
    const unlabelled = first?.type === 'text' && typeof first.text === 'string' && LABEL_BLOCK.test(first.text)
      ? { ...message, content: message.content.slice(1) } : message;
    return stripCopiedLabels(unlabelled);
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
  const messages = visible.map((message, i) => expected[i].id === null ? stripCopiedLabels(message) : labelMessage(message, expected[i].id));
  const positions = expected.flatMap((entry, index) => entry.id === null ? [] : [{ index, id: entry.id }]);
  return { messages, positions, entryIds: expected.map(entry => entry.entryId), snapshot: snapshotOf(messages) };
}
