// Unified entry point for context strategies; v1 timing implementation remains separate.
import timing from './index.ts';
import { registerGuard } from './guard.ts';
import { registerSelective } from './selective.ts';
import { registerAuto } from './auto.ts';
import { createMeter, branchIndex } from './meter.mjs';
import { stamp } from './schema.mjs';

export default function (pi) { setupContext(pi); }

export function setupContext(pi, fixture = {}) {
  const control = registerGuard(pi, fixture, { enableAuto: true });
  let registrationError = false;
  let selective; // set when a model-driven strategy is active
  const meter = createMeter(); // session-local; cleared at session_start, no reload persistence
  pi.on('session_start', (_event, ctx) => {
    meter.reset();
    selective = undefined;
    const mode = control.getConfig()?.values.strategy;
    if (!control.isReady()) return;
    registrationError = false;
    try {
      if (mode === 'timing') timing(pi);
      if (['auto-hard', 'model-hard'].includes(mode)) registerAuto(pi, control);
      if (['model', 'model-hard', 'model-soft'].includes(mode)) selective = registerSelective(pi, control);
    } catch (error) {
      registrationError = true;
      pi.appendEntry('context-strategy-invalid', stamp({ strategy: mode, error: String(error) }));
      console.error(`Context strategy setup failed: ${String(error)}`);
      return;
    }
    if (ctx.hasUI) ctx.ui.setStatus('context-compaction', `context: ${mode}`);
  });
  pi.on('before_agent_start', (_event, ctx) => { if (registrationError) ctx.abort(); });
  pi.registerCommand('context-compaction', {
    description: 'Show the effective context-compaction configuration',
    handler: async (_args, ctx) => {
      if (ctx.hasUI) ctx.ui.notify(JSON.stringify(control.getConfig()?.values ?? { error: 'invalid configuration' }), 'info');
    },
  });
  pi.on('before_provider_request', (event, ctx) => {
    const config = control.getConfig()?.values;
    if (!config || !['model', 'model-hard', 'model-soft'].includes(config.strategy)) return;
    if (selective?.consumeLabelsSkipped()) return; // an unlabelled request gets no meter notice
    try {
      const { payload, attempt } = meter.apply(event.payload, config, branchIndex(ctx.sessionManager.buildSessionProjection().entries, ctx.sessionManager.getBranch()));
      // A recorded attempt is not a delivery claim: guard or transport may still block this request.
      if (attempt) pi.appendEntry('context-meter-attempt', stamp(attempt));
      return payload;
    } catch { return; }
  });
}
