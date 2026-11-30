// Offline Gate 1 spike: native Pi OpenAI serializer, never a network transport.
import { appendFileSync } from 'node:fs';
import { openAICompletionsApi } from '@earendil-works/pi-ai/compat';
import { Type } from 'typebox';

export default function (pi) {
  if (process.env.GATE1_GUARD === '0') return;
  if (process.env.GATE1_GUARD === 'broken') {
    pi.registerProvider('gate1-fixture', { api: 'openai-completions', models: [{ id: 'scripted' }] });
    return;
  }
  const limit = Number(process.env.GATE1_LIMIT);
  if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('Invalid test byte limit');
  const record = (value) => appendFileSync(process.env.GATE1_TRACE, JSON.stringify(value) + '\n');
  const native = openAICompletionsApi();
  let taskRequests = 0;
  let pendingSummary = false;
  let blockedTask = false;
  let failedFits = 0;
  let historyCalls = 0;
  const kindOf = (body) => JSON.stringify(body.messages).includes('You are a context summarization assistant') ? 'summary' : 'task';
  if (process.env.GATE1_MUTATE === '1') pi.on('before_provider_request', (event) => ({
    ...event.payload, messages: [...event.payload.messages, { role: 'user', content: 'm'.repeat(10000) }],
  }));
  if (['summary', 'fallback', 'fallback3'].includes(process.env.GATE1_SCENARIO)) {
    pi.registerTool({ name: 'build_history', label: 'History fixture', description: 'Produce synthetic history', parameters: Type.Object({}),
      async execute() {
        historyCalls++;
        const count = process.env.GATE1_SCENARIO === 'fallback' ? 2000 :
          process.env.GATE1_SCENARIO === 'fallback3' ? (historyCalls <= 3 ? 70 : 2000) : 700;
        return { content: [{ type: 'text', text: 'data '.repeat(count) }], details: {} };
      } });
  }
  if (['fallback', 'fallback3'].includes(process.env.GATE1_SCENARIO)) pi.on('agent_before_settle', (event, ctx) => {
    if (!blockedTask) return;
    blockedTask = false;
    if (failedFits >= 3) {
      record({ event: 'terminal', failedFits });
      return { entries: [...event.entries, { type: 'custom', customType: 'gate1-cap-exhausted', data: { failedFits } }] };
    }
    const branch = ctx.sessionManager.getBranch();
    const hidden = new Set(branch.filter(e => e.type === 'context_edit' && e.replacement === null).map(e => e.targetId));
    const error = branch.findLast(e => e.type === 'message' && e.message.role === 'assistant' &&
      e.message.stopReason === 'error' && e.message.errorMessage?.includes('GATE1_OVERSIZE'));
    const candidates = branch.filter(e => e.type === 'message' && e.message.role === 'assistant' && !hidden.has(e.id) &&
      e.message.content.some(c => c.type === 'toolCall'));
    // This bounded fixture protects the most recent pair in the three-failure scenario.
    const call = process.env.GATE1_SCENARIO === 'fallback3' && candidates.length < 2 ? undefined : candidates[0];
    if (!error || !call) return;
    const ids = call.message.content.filter(c => c.type === 'toolCall').map(c => c.id);
    const results = branch.filter(e => e.type === 'message' && e.message.role === 'toolResult' && ids.includes(e.message.toolCallId));
    if (results.length !== ids.length) return;
    record({ event: 'evict', targets: [call.id, ...results.map(e => e.id)] });
    return { entries: [...event.entries, ...[call.id, ...results.map(e => e.id), error.id].map(targetId =>
      ({ type: 'context_edit', targetId, replacement: null }))], continue: true };
  });
  if (process.env.GATE1_SCENARIO === 'summary') {
    pi.registerTool({ name: 'request_summary', label: 'Summary fixture', description: 'Request native compaction', parameters: Type.Object({}),
      async execute() { pendingSummary = true; return { content: [{ type: 'text', text: 'Summary requested.' }], details: {}, terminate: true }; } });
    pi.on('agent_settled', async (event, ctx) => {
      if (!pendingSummary || event.aborted) return;
      pendingSummary = false;
      const message = await new Promise(resolve => ctx.compact({
        customInstructions: 'x'.repeat(Number(process.env.GATE1_SUMMARY_PADDING || '0')) || undefined,
        onComplete: () => resolve('Summary complete.'),
        onError: (error) => resolve(`Summary error: ${error.message}`),
      }));
      pi.sendMessage({ customType: 'gate1-result', content: message, display: false }, { triggerTurn: true });
    });
  }
  const offlineFetch = async (input, init) => {
    const serialized = input instanceof Request ? await input.clone().text() : String(init?.body);
    const body = JSON.parse(serialized);
    const kind = kindOf(body);
    record({ event: 'fetch', kind, body, bytes: Buffer.byteLength(serialized, 'utf8') });
    if (kind === 'task') taskRequests++;
    const name = kind === 'task' && ['summary', 'fallback', 'fallback3'].includes(process.env.GATE1_SCENARIO)
      ? (taskRequests === 1 || (process.env.GATE1_SCENARIO === 'fallback3' && taskRequests <= 4) ? 'build_history'
        : process.env.GATE1_SCENARIO === 'summary' && taskRequests === 2 ? 'request_summary' : null) : null;
    const delta = name ? { tool_calls: [{ index: 0, id: `tc-${taskRequests}`, type: 'function', function: { name, arguments: '{}' } }] }
      : { content: ['summary', 'fallback', 'fallback3'].includes(process.env.GATE1_SCENARIO) && kind === 'task' ? 'Task continued.' : 'Done.' };
    const chunks = [
      { id: 'fixture', object: 'chat.completion.chunk', created: 1, model: 'scripted', choices: [{ index: 0, delta, finish_reason: null }] },
      { id: 'fixture', object: 'chat.completion.chunk', created: 1, model: 'scripted', choices: [{ index: 0, delta: {}, finish_reason: name ? 'tool_calls' : 'stop' }] },
    ];
    return new Response(chunks.map(x => `data: ${JSON.stringify(x)}\n\n`).join('') + 'data: [DONE]\n\n',
      { status: 200, headers: { 'content-type': 'text/event-stream' } });
  };
  pi.registerProvider('gate1-fixture', {
    baseUrl: 'https://offline.invalid/v1', api: 'openai-completions', apiKey: 'fixture',
    models: [{ id: 'scripted', name: 'scripted', api: 'openai-completions', reasoning: false, input: ['text'],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 32000, maxTokens: 1024 }],
    streamSimple(model, context, options) {
      return native.streamSimple(model, context, { ...options, fetch: offlineFetch,
        async onPayload(payload, m) {
          const transformed = await options?.onPayload?.(payload, m);
          const final = transformed === undefined ? payload : transformed;
          const bytes = Buffer.byteLength(JSON.stringify(final), 'utf8');
          const kind = kindOf(final);
          record({ event: 'gate', kind, bytes, body: final });
          if (bytes > limit) {
            if (kind === 'task') { blockedTask = true; failedFits++; }
            record({ event: 'blocked', kind, bytes }); throw new Error('GATE1_OVERSIZE');
          }
          if (kind === 'task') {
            failedFits = 0;
          }
          return final;
        },
      });
    },
  });
}
