import { createHash } from 'node:crypto';
import { estimateRequest } from './budget.mjs';

// Cache-stable neutral meter. A notice is attached only to the final user or tool message of an outgoing request.
// Once that message has a successor, its notice is replayed byte-identically, but only while the message's unmetered
// serialized content is unchanged (an in-memory fingerprint; nothing about the content is recorded).
// Identity comes only from a leading extension label that names an active branch entry with the same role, or from the
// protected initial user message (the first non-system message, plain text equal to the branch's initial user text).
// The meter never mutates its input; it returns a new payload or the same object when nothing changed.

const LEADING_LABEL = /^\[id:([^\]\r\n]+)\]\n/;
// Leading instruction messages: serialized reasoning routes may use developer instead of system.
const INSTRUCTION_ROLES = new Set(['system', 'developer']);

export function leadingLabel(message) {
  const content = message?.content;
  const text = typeof content === 'string' ? content
    : (Array.isArray(content) && content[0]?.type === 'text' && typeof content[0].text === 'string' ? content[0].text : null);
  const match = text == null ? null : LEADING_LABEL.exec(text);
  return match ? match[1] : null;
}

// Plain text of a message: a string, or an array made only of text parts. Images or other parts make it non-plain (null).
export function plainText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content) || content.some(part => part?.type !== 'text' || typeof part.text !== 'string')) return null;
  return content.map(part => part.text).join('');
}

// Identity map from the ACTIVE projection (omitted or compacted entries are absent), plus the protected initial user
// message from the branch. Projected custom messages are sent as user turns. Only single-message entries are labelled.
export function branchIndex(projectionEntries, branchEntries) {
  const roles = new Map();
  for (const entry of projectionEntries ?? []) {
    const source = entry?.sourceEntry; const messages = entry?.messages ?? [];
    if (!source?.id || messages.length !== 1) continue;
    const role = serializedRole(source, messages[0]);
    if (role) roles.set(source.id, role);
  }
  let initial = null;
  for (const entry of branchEntries ?? []) {
    if (entry?.type === 'message' && entry.message?.role === 'user') { initial = { id: entry.id, text: plainText(entry.message.content) }; break; }
  }
  // The protected initial counts only while its own entry is an active projected user; a compacted-away initial is no identity.
  if (initial && roles.get(initial.id) !== 'user') initial = null;
  return { roles, initial };
}

function serializedRole(source, message) {
  if (source.type === 'custom_message') return ['custom', 'user'].includes(message.role) ? 'user' : null;
  if (source.type !== 'message') return null;
  if (message.role === 'user') return 'user';
  if (message.role === 'assistant') return 'assistant';
  if (message.role === 'toolResult') return 'tool';
  return null;
}

const fingerprint = message => createHash('sha256').update(JSON.stringify(message)).digest('hex');

function attach(message, notice) {
  if (typeof message.content === 'string') return { ...message, content: message.content + notice };
  if (Array.isArray(message.content)) return { ...message, content: [...message.content, { type: 'text', text: notice }] };
  return null;
}

function warningKind(config, units) {
  if (config.strategy === 'model-hard' && units >= Math.ceil(config.budgetTokens * 0.85)) return 'hard';
  if (config.strategy === 'model-soft' && config.warningTokens && units >= config.warningTokens) return 'soft';
  return 'none';
}

function noticeFor(config, units) {
  let notice = `\n[Context estimate: ${units} local units before this notice.]`;
  if (config.strategy === 'model-hard' && units >= Math.ceil(config.budgetTokens * 0.85)) {
    notice += `\n[Warning: context is near the ${config.budgetTokens} local-unit budget.]`;
  } else if (config.strategy === 'model-soft' && config.warningTokens && units >= config.warningTokens) {
    notice += `\n[Warning: soft threshold of ${config.warningTokens} local units reached; consider collapse_context if useful.]`;
  }
  return notice;
}

export function createMeter() {
  const notices = new Map(); // private, session-local: identity key -> { fingerprint, notice }

  // Returns { payload, attempt }. attempt is null or { strategy, units, warning } and records only that a notice was
  // attempted; it is not evidence of dispatch or delivery (guard or transport may still block the request).
  function apply(payload, config, branch = { roles: new Map(), initial: null }) {
    if (!['model', 'model-hard', 'model-soft'].includes(config?.strategy) || !Array.isArray(payload?.messages)) {
      return { payload, attempt: null };
    }
    const messages = payload.messages;
    const last = messages.length - 1;
    const keys = messages.map((message, index) => identityKey(message, index, messages, branch));
    const out = messages.slice();
    const present = new Set(keys.filter(Boolean));
    let changed = false;

    // Replay earlier notices only when the message's unmetered content still matches what was noticed.
    for (let i = 0; i < last; i++) {
      const key = keys[i];
      if (!key) continue;
      const stored = notices.get(key);
      if (!stored) continue;
      if (stored.fingerprint !== fingerprint(messages[i])) { notices.delete(key); continue; }
      const replayed = attach(messages[i], stored.notice);
      if (replayed) { out[i] = replayed; changed = true; }
    }
    for (const key of notices.keys()) if (!present.has(key)) notices.delete(key); // evicted or collapsed away

    // Units are counted over the request with replayed notices and before this request's new notice.
    const units = estimateRequest({ ...payload, messages: out });
    let attempt = null;
    const finalKey = keys[last];
    if (finalKey && ['user', 'tool'].includes(messages[last].role)) {
      const notice = noticeFor(config, units);
      const attached = attach(messages[last], notice);
      if (attached) {
        out[last] = attached; changed = true;
        notices.set(finalKey, { fingerprint: fingerprint(messages[last]), notice });
        attempt = { strategy: config.strategy, units, warning: warningKind(config, units) };
      }
    }
    return { payload: changed ? { ...payload, messages: out } : payload, attempt };
  }

  return { apply, reset() { notices.clear(); } };
}

// Identity of a payload message, or null when it must not receive or replay a notice. The protected initial user message
// is checked first, so an initial whose text begins with an [id:…] lookalike is still the initial.
function identityKey(message, index, messages, branch) {
  if (!['user', 'tool'].includes(message?.role)) return null;
  const initial = branch.initial;
  if (message.role === 'user' && initial?.text != null && index === messages.findIndex(m => !INSTRUCTION_ROLES.has(m?.role)) &&
      plainText(message.content) === initial.text) {
    return `initial:${initial.id}`;
  }
  const label = leadingLabel(message);
  if (label) return branch.roles.get(label) === message.role ? `id:${label}` : null;
  return null;
}
