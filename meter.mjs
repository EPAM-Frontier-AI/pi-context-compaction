import { createHash } from 'node:crypto';

// Cache-stable neutral meter, applied to Pi's own messages (before any provider serializes them), so it behaves the same
// on every provider. The unit is Pi's context tokens (`ctx.getContextUsage().tokens`). A notice is appended as a text
// block to the final user, tool-result or custom message of a request. Once that message has a successor, its notice is
// replayed byte-identically, but only while the message's content is unchanged (an in-memory fingerprint; nothing about
// the content is recorded). Identity is the session entry id of the message in Pi's verified projection.
// The meter never mutates its input.

const NOTICEABLE = new Set(['user', 'toolResult', 'custom']);
const fingerprint = message => createHash('sha256').update(JSON.stringify(message)).digest('hex');

function attach(message, notice) {
  const block = { type: 'text', text: notice };
  if (typeof message.content === 'string') return { ...message, content: [{ type: 'text', text: message.content }, block] };
  if (Array.isArray(message.content)) return { ...message, content: [...message.content, block] };
  return null;
}

function warningKind(config, tokens) {
  return config.strategy === 'model-soft' && config.warnAtTokens && tokens >= config.warnAtTokens ? 'soft' : 'none';
}

function noticeFor(config, tokens) {
  let notice = `\n[Context estimate: ${tokens} tokens before this notice.]`;
  if (warningKind(config, tokens) === 'soft') {
    notice += `\n[Warning: context passed the ${config.warnAtTokens}-token warning level; consider collapse_context if useful.]`;
  }
  return notice;
}

// Removes a trailing meter notice block from every message, shallowly. Used with stripLabels when a request cannot be
// proven to match the session projection, so it goes out as Pi built it.
const NOTICE_BLOCK = /^\n\[Context estimate: \d+ tokens before this notice\.\]/;
export function stripMeter(messages) {
  return messages.map(message => {
    const content = message?.content;
    const tail = Array.isArray(content) ? content[content.length - 1] : undefined;
    return tail?.type === 'text' && typeof tail.text === 'string' && NOTICE_BLOCK.test(tail.text)
      ? { ...message, content: content.slice(0, -1) } : message;
  });
}

export function createMeter() {
  const notices = new Map(); // private, session-local: entry id -> { fingerprint, notice }

  // `messages` are the request's non-system messages and `ids` their session entry ids, in order. Returns
  // { messages, attempt }. attempt is null or { strategy, tokens, unit, warning }; it records that a notice was added to
  // this request's messages, not that a provider received it.
  function apply(messages, ids, config, tokens) {
    if (!['model', 'model-soft'].includes(config?.strategy)) return { messages, attempt: null };
    const last = messages.length - 1;
    const out = messages.slice();
    // Replay earlier notices only when the message still has the content that was noticed.
    for (let i = 0; i < last; i++) {
      const stored = ids[i] && notices.get(ids[i]);
      if (!stored) continue;
      if (stored.fingerprint !== fingerprint(messages[i])) { notices.delete(ids[i]); continue; }
      out[i] = attach(messages[i], stored.notice) ?? messages[i];
    }
    const present = new Set(ids.filter(Boolean));
    for (const id of notices.keys()) if (!present.has(id)) notices.delete(id); // collapsed or compacted away
    let attempt = null;
    if (last >= 0 && ids[last] && Number.isFinite(tokens) && NOTICEABLE.has(messages[last].role)) {
      const notice = noticeFor(config, tokens);
      const attached = attach(messages[last], notice);
      if (attached) {
        out[last] = attached;
        notices.set(ids[last], { fingerprint: fingerprint(messages[last]), notice });
        attempt = { strategy: config.strategy, tokens, unit: 'tokens', warning: warningKind(config, tokens) };
      }
    }
    return { messages: out, attempt };
  }

  return { apply, reset() { notices.clear(); } };
}
