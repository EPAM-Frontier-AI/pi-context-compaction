import { Type } from 'typebox';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { stamp } from './schema.mjs';

export default function (pi: ExtensionAPI) {
  const mode = process.env.PI_CONTEXT_MODE || 'model';
  if (mode !== 'model' && mode !== 'auto') throw new Error('PI_CONTEXT_MODE must be model or auto');
  const rawWarning = process.env.PI_CONTEXT_WARNING_TOKENS || '0';
  if (!/^\d+$/.test(rawWarning) || !Number.isSafeInteger(Number(rawWarning))) {
    throw new Error('PI_CONTEXT_WARNING_TOKENS must be a nonnegative safe integer');
  }
  const warningTokens = Number(rawWarning);
  let pending = false;
  let warned = false;
  let compactionAborted = false;

  pi.on('session_start', () => {
    const automaticCompactionEnabled = pi.getSettings().compaction?.enabled !== false;
    pi.appendEntry('context-compaction-config', stamp({ mode, warningTokens, automaticCompactionEnabled, warnings: [] }));
    if (mode === 'model' && automaticCompactionEnabled) {
      console.error('context-compaction: model mode requires compaction.enabled=false; automatic compaction is still enabled.');
    }
  });
  pi.on('model_select', () => { warned = false; });
  pi.on('session_compact_failed', (event) => { if (event.reason === 'manual') compactionAborted = event.aborted; });
  pi.on('turn_end', (event, ctx) => {
    if (event.outcome !== 'completed') pending = false;
    if (!warningTokens) return;
    const tokens = ctx.getContextUsage()?.tokens;
    if (tokens == null || !Number.isFinite(tokens)) return;
    if (tokens < warningTokens) { warned = false; return; }
    if (warned) return;
    warned = true;
    return { entries: [...event.entries, { type: 'custom_message', customType: 'context-usage-warning',
      content: `Context usage is about ${Math.round(tokens)} tokens (estimate).`, display: false, details: stamp() }] };
  });

  if (mode === 'model') pi.registerTool({
    name: 'compact_context',
    label: 'Compact context',
    description: 'Call alone, without other tools in the same response, to compact context after this run settles and then continue.',
    parameters: Type.Object({}),
    executionMode: 'sequential',
    async execute(id, _params, signal, _onUpdate, ctx) {
      if (signal?.aborted) throw new Error('Compaction request cancelled');
      if (pi.getSettings().compaction?.enabled !== false) {
        return { content: [{ type: 'text', text: 'Model mode requires compaction.enabled to be false in effective Pi settings.' }], details: {}, isError: true };
      }
      if (pending) return { content: [{ type: 'text', text: 'Compaction is already scheduled.' }], details: {}, terminate: true };
      const assistant = ctx.sessionManager.getBranch().findLast((entry) => entry.type === 'message' &&
        entry.message.role === 'assistant' && entry.message.content.some((part) => part.type === 'toolCall' && part.id === id));
      const calls = assistant?.message.content.filter((part) => part.type === 'toolCall');
      if (!calls || calls.length !== 1) {
        return { content: [{ type: 'text', text: 'Call compact_context alone in a new response, with no sibling or nested calls.' }], details: {}, isError: true };
      }
      pending = true;
      return { content: [{ type: 'text', text: 'Compaction scheduled after this run settles.' }], details: {}, terminate: true };
    },
  });

  pi.on('agent_settled', async (event, ctx) => {
    if (!pending) return;
    pending = false;
    if (event.aborted) return;
    compactionAborted = false;
    const result = await new Promise<string>((resolve) => {
      try {
        ctx.compact({
          onComplete: () => resolve('Compaction completed. Continue the task.'),
          onError: (error) => resolve(`Compaction failed: ${error.message}. Continue the task.`),
        });
      } catch (error) {
        resolve(`Compaction failed: ${String(error)}. Continue the task.`);
      }
    });
    if (compactionAborted) return;
    pi.sendMessage({ customType: 'context-compaction', content: result, display: false, details: stamp() }, { triggerTurn: true });
  });
}
