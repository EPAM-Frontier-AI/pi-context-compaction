import { setupContext } from '../context.ts';
import { openAICompletionsApi } from '@earendil-works/pi-ai/compat';
import { Type } from 'typebox';
import { offlineFetch } from './offline-fetch.mjs';

export default function (pi) {
  if (typeof offlineFetch !== 'function') throw new Error('test requires explicit fetch injection');
  setupContext(pi, { fetch: offlineFetch, baseUrl: 'http://127.0.0.1:9/v1',
    autoInstructions: 'x'.repeat(Number(process.env.TEST_SUMMARY_PADDING || '0')) || undefined });
  // Test-only interception of the original provider; URL is independently local-only.
  const native = openAICompletionsApi();
  pi.registerProvider('openrouter', { api: 'openai-completions',
    streamSimple(model, context, options) { return native.streamSimple(model, context, { ...options, fetch: offlineFetch }); } });
  if (process.env.TEST_SCENARIO === 'switch') pi.registerTool({ name: 'switch_model', label: 'Switch model', description: 'Exercise model switch.', parameters: Type.Object({}),
    async execute(_id, _params, _signal, _update, ctx) {
      const model = ctx.modelRegistry.find('guarded-openrouter', 'openai/gpt-6-luna');
      if (!model || !await pi.setModel(model)) throw new Error('test switch failed');
      return { content: [{ type: 'text', text: 'Switched.' }], details: {} };
    } });
  if (['selective', 'auto', 'auto-two', 'manual-hard'].includes(process.env.TEST_SCENARIO)) {
    let n = 0;
    pi.registerTool({ name: 'build_history', label: 'History fixture', description: 'Produce synthetic history.', parameters: Type.Object({}),
      async execute() { n++; return { content: [{ type: 'text', text: 'data '.repeat(n === 11 || n === 22 ? Number(process.env.TEST_SIZE) : 70) }], details: {} }; } });
  }
  if (process.env.TEST_SCENARIO === 'manual-hard') {
    let pending = false;
    pi.registerTool({ name: 'request_summary', label: 'Summary fixture', description: 'Trigger native summary', parameters: Type.Object({}),
      async execute() { pending = true; return { content: [{ type: 'text', text: 'Requested.' }], details: {}, terminate: true }; } });
    pi.on('agent_settled', async (event, ctx) => {
      if (!pending || event.aborted) return;
      pending = false;
      await new Promise(resolve => ctx.compact({ customInstructions: 'x'.repeat(Number(process.env.TEST_SUMMARY_PADDING || '0')) || undefined,
        onComplete: resolve, onError: resolve }));
    });
  }
}
