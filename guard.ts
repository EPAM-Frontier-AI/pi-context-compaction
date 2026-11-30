// Capped OpenRouter route. Budget units are local estimates, not provider tokens.
import { getBuiltinModel } from '@earendil-works/pi-ai/providers/all';
import { openAICompletionsApi } from '@earendil-works/pi-ai/compat';
import { estimateRequest } from './budget.mjs';
import { oldestEviction } from './fallback.mjs';

const IDS = ['openai/gpt-6-luna', 'thinkingmachines/inkling-2-mini', 'deepseek/deepseek-v4.1-flash-1017', 'z-ai/glm-5.3-flash'];

export default function (pi) {
  registerGuard(pi);
}

// Optional injection is for a trusted in-process offline test fixture, never env-driven.
export function registerGuard(pi, fixture = {}) {
  const baseUrl = fixture.baseUrl ?? 'https://openrouter.ai/api/v1';
  const strategy = process.env.PI_CONTEXT_STRATEGY;
  const budget = Number(process.env.PI_CONTEXT_BUDGET_TOKENS);
  if (!['Ext-B', 'Int-B-Hard'].includes(strategy) || !Number.isSafeInteger(budget) || budget <= 0) {
    throw new Error('CONTEXT_BUDGET requires a capped strategy and positive integer budget');
  }
  const models = IDS.map(id => {
    const model = getBuiltinModel('openrouter', id);
    return model && { ...model, baseUrl };
  });
  if (models.some(model => !model || model.api !== 'openai-completions')) {
    throw new Error('CONTEXT_BUDGET missing expected Pi OpenRouter model metadata');
  }
  let ready = false, sessionId, failedFits = 0, pendingFailure, halted = false;
  const allowedModel = (model) => model?.provider === 'guarded-openrouter' && IDS.includes(model.id) && model.api === 'openai-completions';
  pi.on('session_start', (_event, ctx) => {
    sessionId = ctx.sessionManager.getSessionId();
    const automaticCompactionEnabled = pi.getSettings().compaction?.enabled !== false;
    ready = !automaticCompactionEnabled && allowedModel(ctx.model);
    pi.appendEntry('context-compaction-config', { strategy, budgetTokens: budget, automaticCompactionEnabled,
      metric: 'utf8-bytes-div4-plus-1600-per-inline-image', guardReady: ready });
    if (!ready) console.error('CONTEXT_BUDGET guard not ready; check provider/model and compaction.enabled=false');
  });
  pi.on('before_agent_start', (_event, ctx) => {
    if (!ready || halted || !allowedModel(ctx.model)) ctx.abort();
  });
  pi.on('model_select', (_event, ctx) => {
    if (!allowedModel(ctx.model)) { ready = false; ctx.abort(); }
  });
  pi.on('agent_before_settle', (event, ctx) => {
    if (!pendingFailure || !pendingFailure.task) return;
    const failure = pendingFailure;
    pendingFailure = undefined;
    const branch = ctx.sessionManager.getBranch();
    const error = branch.findLast(e => e.type === 'message' && e.message.role === 'assistant' &&
      e.message.stopReason === 'error' && e.message.errorMessage?.includes('CONTEXT_BUDGET'));
    const firstUser = branch.find(e => e.type === 'message' && e.message.role === 'user');
    const projected = ctx.sessionManager.buildSessionProjection().entries.filter(e => e.sourceEntry.id !== error?.id);
    const targets = error && firstUser && failure.reason === 'oversize' && failedFits < 3
      ? oldestEviction(projected, firstUser.id, 10) : null;
    if (!targets) {
      halted = true;
      return { entries: [...event.entries, { type: 'custom', customType: 'context-cap-exhausted',
        data: { strategy, failedFits, budgetTokens: budget, units: failure.units, reason: failure.reason } }] };
    }
    return { entries: [...event.entries, ...[...targets, error.id].map(targetId => ({ type: 'context_edit', targetId, replacement: null })),
      { type: 'custom', customType: 'context-cap-eviction', data: { targets, failedFits, units: failure.units } }], continue: true };
  });
  pi.on('session_compact_failed', (event) => {
    if (!pendingFailure || pendingFailure.task) return;
    halted = true;
    pi.appendEntry('context-cap-exhausted', { strategy, failedFits, budgetTokens: budget,
      units: pendingFailure.units, reason: `summary-${pendingFailure.reason}`, aborted: event.aborted });
    pendingFailure = undefined;
  });
  const native = openAICompletionsApi();
  pi.registerProvider('guarded-openrouter', {
    baseUrl, apiKey: '$OPENROUTER_API_KEY', api: 'openai-completions', models,
    streamSimple(model, context, options) {
      if (halted || !ready || !IDS.includes(model.id) || model.api !== 'openai-completions' || model.baseUrl !== baseUrl) {
        throw new Error('CONTEXT_BUDGET unsupported or unready guarded route');
      }
      return native.streamSimple(model, context, { ...options, ...(fixture.fetch ? { fetch: fixture.fetch } : {}), async onPayload(payload, m) {
        const transformed = await options?.onPayload?.(payload, m);
        const final = transformed === undefined ? payload : transformed;
        const task = options?.sessionId === sessionId;
        let units;
        try {
          if (!final || final.model !== model.id) throw new Error('model changed');
          units = estimateRequest(final);
        }
        catch {
          failedFits++; pendingFailure = { task, reason: 'unsupported', units: null };
          throw new Error('CONTEXT_BUDGET unsupported request content');
        }
        if (units > budget) {
          failedFits++; pendingFailure = { task, reason: 'oversize', units };
          throw new Error(`CONTEXT_BUDGET exceeded: ${units} > ${budget} local units`);
        }
        if (task) { failedFits = 0; pendingFailure = undefined; }
        return final;
      } });
    },
  });
}
