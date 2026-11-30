import { registerGuard } from '../guard.ts';
import { offlineFetch } from './offline-fetch.mjs';
import { Type } from 'typebox';
import { registerSelective } from '../selective.ts';
import { appendFileSync } from 'node:fs';

export default function (pi) {
  if (typeof offlineFetch !== 'function') throw new Error('test requires explicit fetch injection');
  registerGuard(pi, { fetch: offlineFetch, baseUrl: 'http://127.0.0.1:9/v1' });
  if (process.env.TEST_SCENARIO === 'selective') registerSelective(pi);
  pi.on('before_provider_request', (_event, ctx) => appendFileSync(process.env.TEST_PROVIDER_EVENTS, JSON.stringify({ provider: ctx.model?.provider }) + '\n'));
  if (['switch', 'switch-alias'].includes(process.env.TEST_SCENARIO)) pi.registerTool({ name: 'switch_model', label: 'Switch model', description: 'Exercise model switch.', parameters: Type.Object({}),
    async execute(_id, _params, _signal, _update, ctx) {
      const model = process.env.TEST_SCENARIO === 'switch-alias'
        ? ctx.modelRegistry.find('guarded-openrouter', 'deepseek/deepseek-v4.1-flash-1017')
        : ctx.modelRegistry.find('openrouter', 'openai/gpt-6-luna');
      if (!model || !await pi.setModel(model)) throw new Error('test switch failed');
      return { content: [{ type: 'text', text: 'Switched.' }], details: {} };
    } });
  if (process.env.TEST_SCENARIO === 'rewritten-model') pi.on('before_provider_request', event => ({ ...event.payload, model: 'not-the-requested-model' }));
  if (process.env.TEST_SCENARIO === 'unknown-image') pi.on('before_provider_request', event => ({
    ...event.payload, messages: [...event.payload.messages, { role: 'user', content: [{ type: 'image_url', image_url: { url: 'https://invalid/image.png' } }] }],
  }));
  if (['fallback', 'summary', 'selective'].includes(process.env.TEST_SCENARIO)) {
    let n = 0;
    pi.registerTool({ name: 'build_history', label: 'Build history', description: 'Synthetic test output.', parameters: Type.Object({}),
      async execute() { n++; return { content: [{ type: 'text', text: 'data '.repeat(n === 11 ? Number(process.env.TEST_SIZE) : 70) }], details: {} }; } });
  }
  if (process.env.TEST_SCENARIO === 'summary') {
    let pending = false;
    pi.registerTool({ name: 'request_summary', label: 'Request summary', description: 'Test native compaction.', parameters: Type.Object({}),
      async execute() { pending = true; return { content: [{ type: 'text', text: 'Requested.' }], details: {}, terminate: true }; } });
    pi.on('agent_settled', async (event, ctx) => {
      if (!pending || event.aborted) return;
      pending = false;
      const message = await new Promise(resolve => ctx.compact({
        customInstructions: 'x'.repeat(Number(process.env.TEST_SUMMARY_PADDING)) || undefined,
        onComplete: () => resolve('Summary complete.'), onError: error => resolve(`Summary error: ${error.message}`),
      }));
      pi.sendMessage({ customType: 'fixture-summary', content: message, display: false }, { triggerTurn: true });
    });
  }
}
