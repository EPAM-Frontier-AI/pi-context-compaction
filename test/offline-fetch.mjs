// Explicitly injected into the native client; never reaches a network.
import { appendFileSync } from 'node:fs';
let calls = 0, taskCalls = 0;
let selectedResult;
export async function offlineFetch(input, init) {
  const request = input instanceof Request ? input : new Request(input, init);
  if (!request.url.startsWith('http://127.0.0.1:9/')) throw new Error('test refused non-local endpoint');
  const body = await request.text();
  appendFileSync(process.env.TEST_FETCH_TRACE, JSON.stringify({ url: request.url, body: JSON.parse(body),
    auth: request.headers.has('authorization') }) + '\n');
  calls++;
  const bodyObject = JSON.parse(body);
  const summary = JSON.stringify(bodyObject.messages).includes('You are a context summarization assistant');
  if (!summary) taskCalls++;
  const name = process.env.TEST_SCENARIO === 'auto-two' && taskCalls <= 22 && !summary ? 'build_history'
    : ['fallback', 'auto', 'manual-hard'].includes(process.env.TEST_SCENARIO) && calls <= 11 && !summary ? 'build_history'
    : process.env.TEST_SCENARIO === 'manual-hard' && calls === 12 && !summary ? 'request_summary'
    : process.env.TEST_SCENARIO === 'selective' && calls === 1 ? 'build_history'
    : process.env.TEST_SCENARIO === 'selective' && calls === 2 ? 'context_catalog'
    : process.env.TEST_SCENARIO === 'selective' && calls === 3 ? 'collapse_context'
    : process.env.TEST_SCENARIO === 'selective' && calls === 4 ? 'retrieve_context'
    : ['switch', 'switch-alias'].includes(process.env.TEST_SCENARIO) && calls === 1 ? 'switch_model'
    : process.env.TEST_SCENARIO === 'summary' && !summary && calls === 1 ? 'build_history'
    : process.env.TEST_SCENARIO === 'summary' && !summary && calls === 2 ? 'request_summary' : null;
  const tool = name !== null;
  let args = {};
  if (name === 'collapse_context') {
    const catalog = JSON.parse(bodyObject.messages.findLast(m => m.role === 'tool').content);
    const assistant = catalog.events.find(e => e.role === 'assistant' && e.toolCalls?.includes('tc-1'));
    const result = catalog.events.find(e => e.role === 'toolResult' && e.toolCallId === 'tc-1');
    if (!assistant || !result) throw new Error('test catalog omitted fixture pair');
    selectedResult = result.id;
    args = { start_id: assistant.id, end_id: result.id, summary: 'Recovered summary' };
  } else if (name === 'retrieve_context') args = { id: selectedResult };
  const delta = tool ? { tool_calls: [{ index: 0, id: `tc-${calls}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] } : { content: summary ? 'Summary.' : 'Done.' };
  const chunks = [
    { id: 'fixture', object: 'chat.completion.chunk', created: 1, model: 'openai/gpt-6-luna', choices: [{ index: 0, delta, finish_reason: null }] },
    { id: 'fixture', object: 'chat.completion.chunk', created: 1, model: 'openai/gpt-6-luna', choices: [{ index: 0, delta: {}, finish_reason: tool ? 'tool_calls' : 'stop' }] },
  ];
  return new Response(chunks.map(x => `data: ${JSON.stringify(x)}\n\n`).join('') + 'data: [DONE]\n\n',
    { status: 200, headers: { 'content-type': 'text/event-stream' } });
}
