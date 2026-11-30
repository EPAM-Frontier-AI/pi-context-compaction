import { estimateRequest } from './budget.mjs';

// Add a neutral meter to an existing final user/tool message, never a new user turn.
// This is an outgoing-payload copy; the persisted session and earlier messages stay unchanged.
export function addMeter(payload, config) {
  if (!['model', 'model-hard', 'model-soft'].includes(config.strategy) || !Array.isArray(payload?.messages)) return payload;
  const last = payload.messages.at(-1);
  if (!last || !['user', 'tool'].includes(last.role)) return payload;
  const units = estimateRequest(payload);
  let notice = `\n[Context estimate: ${units} local units before this notice.]`;
  if (config.strategy === 'model-hard' && units >= Math.ceil(config.budgetTokens * 0.85)) {
    notice += `\n[Warning: context is near the ${config.budgetTokens} local-unit budget.]`;
  } else if (config.strategy === 'model-soft' && config.warningTokens && units >= config.warningTokens) {
    notice += `\n[Warning: soft threshold of ${config.warningTokens} local units reached; consider collapse_context if useful.]`;
  }
  let content;
  if (typeof last.content === 'string') content = last.content + notice;
  else if (Array.isArray(last.content)) content = [...last.content, { type: 'text', text: notice }];
  else return payload;
  return { ...payload, messages: [...payload.messages.slice(0, -1), { ...last, content }] };
}
