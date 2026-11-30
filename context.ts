// Unified entry point for context strategies; v1 timing implementation remains separate.
import timing from './index.ts';
import { registerGuard } from './guard.ts';
import { registerSelective } from './selective.ts';
import { estimateRequest } from './budget.mjs';

export default function (pi) { setupContext(pi); }

export function setupContext(pi, fixture = {}) {
  const control = registerGuard(pi, fixture);
  pi.on('session_start', (_event, ctx) => {
    const mode = control.getConfig()?.values.strategy;
    if (!control.isReady()) return;
    if (['Ext-B', 'Int-B-Hard'].includes(mode)) {
      pi.appendEntry('context-strategy-unavailable', { strategy: mode, reason: 'native retention and summary fallback not implemented' });
      console.error(`CONTEXT_BUDGET ${mode} is incomplete; no request will be sent`);
      return;
    }
    if (mode === 'timing') timing(pi);
    if (['Int-A', 'Int-B-Hard', 'Int-B-Soft'].includes(mode)) registerSelective(pi);
    if (ctx.hasUI) ctx.ui.setStatus('context-compaction', `context: ${mode}`);
  });
  pi.on('before_agent_start', (_event, ctx) => {
    if (['Ext-B', 'Int-B-Hard'].includes(control.getConfig()?.values.strategy)) ctx.abort();
  });
  pi.registerCommand('context-compaction', {
    description: 'Show the effective context-compaction configuration',
    handler: async (_args, ctx) => {
      if (ctx.hasUI) ctx.ui.notify(JSON.stringify(control.getConfig()?.values ?? { error: 'invalid configuration' }), 'info');
    },
  });
  pi.on('before_provider_request', (event) => {
    const config = control.getConfig()?.values;
    if (!config || !['Int-A', 'Int-B-Hard', 'Int-B-Soft'].includes(config.strategy)) return;
    let units;
    try { units = estimateRequest(event.payload); } catch { return; }
    let text = `Local context estimate before this notice: ${units} units.`;
    if (config.strategy === 'Int-B-Hard') {
      text += ` Budget ${config.budgetTokens}; consider collapse_context around 85% of the budget.`;
      if (units >= Math.ceil(config.budgetTokens * 0.85)) text += ' Warning: context is near the local budget.';
    } else if (config.strategy === 'Int-B-Soft' && config.warningTokens && units >= config.warningTokens) {
      text += ` Warning: the ${config.warningTokens}-unit soft threshold is reached.`;
    }
    return { ...event.payload, messages: [...event.payload.messages, { role: 'user', content: text }] };
  });
}
