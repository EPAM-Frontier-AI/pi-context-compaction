// Capped OpenRouter route. Budget units are local estimates, not provider tokens.
import { getBuiltinModel } from '@earendil-works/pi-ai/providers/all';
import { openAICompletionsApi } from '@earendil-works/pi-ai/compat';
import { CONFIG_DIR_NAME, getAgentDir } from '@earendil-works/pi-coding-agent';
import { join } from 'node:path';
import { flagKeys, loadConfig, resolveConfig } from './config.mjs';
import { stamp } from './schema.mjs';
import { estimateRequest } from './budget.mjs';
import { oldestEviction, newestActiveGroupSize, pairingProblem } from './fallback.mjs';
import { planAutoCompaction } from './auto.mjs';

const IDS = ['openai/gpt-6-luna', 'thinkingmachines/inkling-2-mini', 'deepseek/deepseek-v4.1-flash-1017', 'z-ai/glm-5.3-flash'];

export default function (pi) {
  registerGuard(pi);
}

// Optional injection is for a trusted in-process offline test fixture, never env-driven.
export function registerGuard(pi, fixture = {}, guardOptions = {}) {
  const baseUrl = fixture.baseUrl ?? 'https://openrouter.ai/api/v1';
  for (const name of Object.values(flagKeys)) pi.registerFlag(name, { type: 'string', description: `Context compaction ${name}` });
  const models = IDS.map(id => {
    const model = getBuiltinModel('openrouter', id);
    return model && { ...model, baseUrl };
  });
  if (models.some(model => !model || model.api !== 'openai-completions')) {
    throw new Error('CONTEXT_BUDGET missing expected Pi OpenRouter model metadata');
  }
  let ready = false, capped = false, sessionId, sourceModel, selectedModelId, failedFits = 0, pendingFailure, halted = false, config, strategy, budget, lastUnits;
  let autoArmed = true, pendingAuto, autoBoundaryReady = false, sessionManager;
  // auto-hard can summarize only if some older, non-initial events lie outside the retained suffix.
  const autoFeasible = () => {
    const initial = sessionManager.getBranch().find(e => e.type === 'message' && e.message.role === 'user');
    return !!initial && planAutoCompaction(sessionManager.buildSessionProjection().entries, initial.id, config.values.keepRecentEvents) !== null;
  };
  const allowedModel = (model) => model?.provider === 'guarded-openrouter' && IDS.includes(model.id) && model.api === 'openai-completions';
  const hardSettingsReady = (model) => {
    const settings = pi.getSettings();
    const compaction = settings.compaction ?? {};
    const keepTokens = compaction.modelOverrides?.[`${model?.provider}/${model?.id}`]?.keepRecentTokens ?? compaction.keepRecentTokens ?? 20000;
    return compaction.enabled === false && settings.cacheWarming === 'off' && (!guardOptions.enableAuto || keepTokens === 0);
  };
  pi.on('session_start', (_event, ctx) => {
    sessionId = ctx.sessionManager.getSessionId();
    sessionManager = ctx.sessionManager;
    ready = false; halted = false; failedFits = 0; pendingFailure = undefined; config = undefined;
    autoArmed = true; pendingAuto = undefined; autoBoundaryReady = false;
    try {
      const flags = Object.fromEntries(Object.values(flagKeys).map(name => [name, pi.getFlag(name)]));
      config = loadConfig({ agentDir: getAgentDir(), projectDir: join(ctx.cwd, CONFIG_DIR_NAME),
        projectTrusted: ctx.isProjectTrusted(), env: process.env, flags });
    } catch (error) {
      // loadConfig reports problems as warnings; an unexpected failure still must not stop the session.
      config = resolveConfig({ warnings: [`Configuration could not be loaded (${String(error)}); using defaults`] });
    }
    ({ strategy, budgetTokens: budget } = config.values);
    for (const warning of config.warnings) {
      console.error(`context-compaction: ${warning}`);
      if (ctx.hasUI) ctx.ui.notify(`context-compaction: ${warning}`, 'warning');
    }
    const automaticCompactionEnabled = pi.getSettings().compaction?.enabled !== false;
    selectedModelId = ctx.model?.id;
    sourceModel = selectedModelId ? ctx.modelRegistry.find('openrouter', selectedModelId) : undefined;
    capped = ['auto-hard', 'model-hard'].includes(strategy);
    ready = capped ? hardSettingsReady(ctx.model) && allowedModel(ctx.model) && sourceModel?.api === 'openai-completions' && sourceModel.baseUrl === baseUrl
      : ctx.model?.provider !== 'guarded-openrouter';
    pi.appendEntry('context-compaction-config', stamp({ ...config.values, sources: config.sources, warnings: config.warnings, automaticCompactionEnabled,
      metric: 'utf8-bytes-div4-plus-1600-per-inline-image', guardReady: capped ? ready : null }));
    if (!ready) console.error('CONTEXT_BUDGET guard not ready; check provider/model and compaction.enabled=false');
  });
  pi.on('before_agent_start', (_event, ctx) => {
    if (!ready || halted || (capped && (!allowedModel(ctx.model) || ctx.model?.id !== selectedModelId || !hardSettingsReady(ctx.model))) ||
        (!capped && ctx.model?.provider === 'guarded-openrouter')) ctx.abort();
  });
  pi.on('model_select', (_event, ctx) => {
    if (!capped) {
      if (ctx.model?.provider === 'guarded-openrouter') { ready = false; ctx.abort(); }
      return;
    }
    sourceModel = ctx.model?.id ? ctx.modelRegistry.find('openrouter', ctx.model.id) : undefined;
    if (!allowedModel(ctx.model) || ctx.model?.id !== selectedModelId || !hardSettingsReady(ctx.model) || sourceModel?.api !== 'openai-completions' || sourceModel.baseUrl !== baseUrl) {
      ready = false; ctx.abort();
    }
  });
  pi.on('agent_before_settle', (event, ctx) => {
    if (pendingAuto && !autoBoundaryReady) {
      const error = ctx.sessionManager.getBranch().findLast(e => e.type === 'message' && e.message.role === 'assistant' &&
        e.message.stopReason === 'error' && e.message.errorMessage?.includes('CONTEXT_AUTO_COMPACT'));
      if (!error) {
        halted = true;
        return { entries: [...event.entries, { type: 'custom', customType: 'context-auto-failed',
          data: stamp({ reason: 'missing-auto-trigger-error' }) }] };
      }
      autoBoundaryReady = true;
      return { entries: [...event.entries, { type: 'context_edit', targetId: error.id, replacement: null },
        { type: 'custom', customType: 'context-auto-trigger',
          data: stamp({ units: pendingAuto.units, budgetTokens: budget }) }] };
    }
    if (!pendingFailure || !pendingFailure.task) return;
    const failure = pendingFailure;
    pendingFailure = undefined;
    const branch = ctx.sessionManager.getBranch();
    const error = branch.findLast(e => e.type === 'message' && e.message.role === 'assistant' &&
      e.message.stopReason === 'error' && e.message.errorMessage?.includes('CONTEXT_BUDGET'));
    const firstUser = branch.find(e => e.type === 'message' && e.message.role === 'user');
    const projected = ctx.sessionManager.buildSessionProjection().entries.filter(e => e.sourceEntry.id !== error?.id);
    const targets = error && firstUser && failure.reason === 'oversize' && failedFits < config.values.maxOverflowRetries
      ? oldestEviction(projected, firstUser.id, newestActiveGroupSize(projected)) : null;
    if (!targets) {
      halted = true;
      return { entries: [...event.entries, { type: 'custom', customType: 'context-cap-exhausted',
          data: stamp({ strategy, failedFits, budgetTokens: budget, units: failure.units, reason: failure.reason }) }] };
    }
    return { entries: [...event.entries, ...[...targets, error.id].map(targetId => ({ type: 'context_edit', targetId, replacement: null })),
      { type: 'custom', customType: 'context-cap-eviction',
          data: stamp({ targets, failedFits, units: failure.units }) }], continue: true };
  });
  pi.on('agent_settled', async (event, ctx) => {
    if (!pendingAuto || !autoBoundaryReady) return;
    pendingAuto = undefined; autoBoundaryReady = false;
    if (event.aborted) return;
    const outcome = await new Promise(resolve => ctx.compact({
      customInstructions: fixture.autoInstructions,
      onComplete: () => resolve({ ok: true }), onError: error => resolve({ ok: false, message: error.message }),
    }));
    if (!outcome.ok || halted) {
      halted = true;
      pi.appendEntry('context-auto-failed', stamp({ reason: outcome.message ?? 'compaction failed' }));
      return;
    }
    pi.sendMessage({ customType: 'context-auto-continue', content: 'Continue the task.', display: false, details: stamp() }, { triggerTurn: true });
  });
  pi.on('session_compact_failed', (event) => {
    if (!pendingFailure || pendingFailure.task) return;
    halted = true;
    pi.appendEntry('context-cap-exhausted', stamp({ strategy, failedFits, budgetTokens: budget,
      units: pendingFailure.units, reason: `summary-${pendingFailure.reason}`, aborted: event.aborted }));
    pendingFailure = undefined;
  });
  const native = openAICompletionsApi();
  pi.registerProvider('guarded-openrouter', {
    baseUrl, apiKey: '$OPENROUTER_API_KEY', api: 'openai-completions', models,
    streamSimple(model, context, options) {
      if (!capped || halted || !ready || !hardSettingsReady(model) || model.id !== selectedModelId || !IDS.includes(model.id) || model.api !== 'openai-completions' || model.baseUrl !== baseUrl || sourceModel?.id !== model.id) {
        throw new Error('CONTEXT_BUDGET unsupported or unready guarded route');
      }
      // Use Pi's resolved original model metadata, including provider/model routing overrides.
      const routedModel = { ...sourceModel, provider: 'guarded-openrouter', baseUrl };
      return native.streamSimple(routedModel, context, { ...options, ...(fixture.fetch ? { fetch: fixture.fetch } : {}), async onPayload(payload, m) {
        const transformed = await options?.onPayload?.(payload, m);
        const final = transformed === undefined ? payload : transformed;
        const task = options?.sessionId === sessionId;
        const record = (units, outcome) => pi.appendEntry('context-request-check', stamp({
          kind: task ? 'task' : 'summary', units, budget, outcome,
        }));
        let units;
        try {
          if (!final || final.model !== model.id) throw new Error('model changed');
          units = estimateRequest(final);
        }
        catch {
          record(null, 'unsupported');
          failedFits++; pendingFailure = { task, reason: 'unsupported', units: null };
          throw new Error('CONTEXT_BUDGET unsupported request content');
        }
        if (task) {
          // Fail closed before any other decision: a capped task request with an unpaired native projection is never sent.
          const problem = pairingProblem(sessionManager.buildSessionProjection().entries);
          if (problem) {
            record(null, 'unsupported');
            pi.appendEntry('context-projection-unsafe', stamp({ reason: problem }));
            halted = true;
            throw new Error(`CONTEXT_BUDGET unsafe projection: ${problem}`);
          }
        }
        if (task && guardOptions.enableAuto && strategy === 'auto-hard' && autoArmed && units >= Math.ceil(budget * config.values.autoTriggerRatio)) {
          let feasible;
          try { feasible = autoFeasible(); }
          catch {
            halted = true;
            pi.appendEntry('context-projection-unsafe', stamp({ reason: 'projection-error' }));
            throw new Error('CONTEXT_BUDGET unsafe projection: projection-error');
          }
          if (feasible) {
            record(units, 'auto-trigger');
            autoArmed = false; pendingAuto = { units };
            throw new Error('CONTEXT_AUTO_COMPACT');
          }
          // Nothing older can be summarized yet: stay armed and re-check as history grows; no halt and no disarm.
          pi.appendEntry('context-auto-deferred', stamp({ units, budget, keepRecentEvents: config.values.keepRecentEvents }));
        }
        if (units > budget) {
          record(units, 'blocked');
          failedFits++; pendingFailure = { task, reason: 'oversize', units };
          throw new Error(`CONTEXT_BUDGET exceeded: ${units} > ${budget} local units`);
        }
        record(units, 'allowed');
        failedFits = 0; pendingFailure = undefined;
        if (task) {
          lastUnits = units;
          if (units < Math.ceil(budget * config.values.autoTriggerRatio)) autoArmed = true;
        }
        return final;
      } });
    },
  });
  return { getConfig: () => config, isReady: () => ready, isCapped: () => capped, getLastUnits: () => lastUnits };
}
