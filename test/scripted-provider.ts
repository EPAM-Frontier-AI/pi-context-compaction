// Deterministic, in-process test provider: no HTTP, credentials or real inference.
import { appendFileSync } from 'node:fs';

export default function (pi) {
  let calls = 0;
  pi.registerTool({ name: 'fixture_big', label: 'Fixture data', description: 'Offline data',
    parameters: { type: 'object', properties: {} },
    async execute() { return { content: [{ type: 'text', text: 'data '.repeat(500) }], details: {} }; },
  });
  pi.registerProvider('offline-fixture', {
    baseUrl: 'http://127.0.0.1:9', api: 'openai-completions', apiKey: 'fixture',
    models: [{ id: 'scripted', name: 'scripted', reasoning: false, input: ['text'],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 32000, maxTokens: 1024 }],
    streamSimple(_model, context) {
      calls++;
      const n = calls;
      const usage = { input: 100, output: 20, cacheRead: 0, cacheWrite: 0, totalTokens: 120,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
      const record = (event) => appendFileSync(process.env.TEST_TRACE, JSON.stringify({ event, n, context }) + '\n');
      record('start');
      const result = async () => {
        if (n === 3) await new Promise(resolve => setTimeout(resolve, 80));
        const tool = { type: 'toolCall', id: `compact-${n}`, name: 'compact_context', arguments: {} };
        const content = n === 1 ? [tool, { type: 'toolCall', id: 'data-1', name: 'fixture_big', arguments: {} }]
          : n === 2 ? [tool] : [{ type: 'text', text: n === 3 ? 'Checkpoint summary' : 'Task continued.' }];
        const message = { role: 'assistant', content, api: 'openai-completions', provider: 'offline-fixture',
          model: 'scripted', usage, stopReason: n <= 2 ? 'toolUse' : 'stop', timestamp: Date.now() };
        if (n === 3 && process.env.TEST_FAIL_SUMMARY === '1') {
          message.stopReason = 'error';
          message.errorMessage = 'Scripted summary failure';
        }
        record('finish');
        return message;
      };
      return { async *[Symbol.asyncIterator]() {}, result };
    },
  });
}
