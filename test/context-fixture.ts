import { setupContext } from '../context.ts';
import { openAICompletionsApi } from '@earendil-works/pi-ai/compat';
import { Type } from 'typebox';
import { offlineFetch } from './offline-fetch.mjs';

export default function (pi) {
  if (typeof offlineFetch !== 'function') throw new Error('test requires explicit fetch injection');
  setupContext(pi, { fetch: offlineFetch, baseUrl: 'http://127.0.0.1:9/v1' });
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
  if (process.env.TEST_SCENARIO === 'selective') {
    pi.registerTool({ name: 'build_history', label: 'History fixture', description: 'Produce synthetic history.', parameters: Type.Object({}),
      async execute() { return { content: [{ type: 'text', text: 'data '.repeat(70) }], details: {} }; } });
  }
}
