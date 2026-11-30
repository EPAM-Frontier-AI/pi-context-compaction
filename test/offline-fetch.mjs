// Explicitly injected into the native client; never reaches a network.
import { appendFileSync } from 'node:fs';
let calls = 0, taskCalls = 0;
let selectedResult, holderId;
// Scripted tool plans for selective scenarios; the request number is the index into the plan.
const PLANS = {
  selective: ['build_history', 'collapse_context', 'retrieve_context'],
  middle: ['build_history', 'build_history', 'build_history', 'collapse_context', 'retrieve_context'],
  two: ['build_history', 'build_history', 'build_history', 'collapse_context', 'collapse_context', 'retrieve_context'],
  carry: ['build_history', 'build_history', 'build_history', 'collapse_context', 'collapse_context', 'retrieve_context'],
  holder: ['build_history', 'build_history', 'build_history', 'collapse_context', 'collapse_context', 'retrieve_context', 'retrieve_context'],
};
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
    : PLANS[process.env.TEST_SCENARIO] && !summary ? (PLANS[process.env.TEST_SCENARIO][calls - 1] ?? null)
    : ['switch', 'switch-alias'].includes(process.env.TEST_SCENARIO) && calls === 1 ? 'switch_model'
    : process.env.TEST_SCENARIO === 'summary' && !summary && calls === 1 ? 'build_history'
    : process.env.TEST_SCENARIO === 'summary' && !summary && calls === 2 ? 'request_summary' : null;
  const tool = name !== null;
  let args = {};
  // IDs come only from the inline [id:...] labels and [archived ids: ...] headers the extension adds to this request.
  const labelOf = message => (JSON.stringify(message ?? {}).match(/\[id:([^\]]+)\]/) ?? [])[1];
  const pairOf = id => ({ start: labelOf(bodyObject.messages.find(m => m.tool_calls?.some(c => c.id === id))),
    end: labelOf(bodyObject.messages.find(m => m.role === 'tool' && m.tool_call_id === id)) });
  if (name === 'collapse_context') {
    const scenario = process.env.TEST_SCENARIO;
    let range;
    if (calls === 2) range = pairOf('tc-1');
    else if (calls === 4) range = pairOf('tc-2');
    else if ((scenario === 'two' || scenario === 'holder') && calls === 5) range = pairOf('tc-3');
    else if (scenario === 'carry' && calls === 5) {
      // The second range starts at the holder of the first summary, so its archive must be carried forward.
      const holder = bodyObject.messages.find(m => JSON.stringify(m).includes('[archived ids:') && JSON.stringify(m).includes(selectedResult));
      range = { start: labelOf(holder), end: pairOf('tc-3').end };
    }
    if (!range?.start || !range?.end) throw new Error('test labels omitted fixture range');
    if (calls === 2 || calls === 4) selectedResult = range.end;
    if (calls === 4) holderId = range.start;
    args = { start_id: range.start, end_id: range.end, summary: 'Recovered summary' };
  } else if (name === 'retrieve_context') args = { id: process.env.TEST_SCENARIO === 'holder' && calls === 6 ? holderId : selectedResult };
  const delta = tool ? { tool_calls: [{ index: 0, id: `tc-${calls}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] } : { content: summary ? 'Summary.' : 'Done.' };
  const chunks = [
    { id: 'fixture', object: 'chat.completion.chunk', created: 1, model: 'openai/gpt-6-luna', choices: [{ index: 0, delta, finish_reason: null }] },
    { id: 'fixture', object: 'chat.completion.chunk', created: 1, model: 'openai/gpt-6-luna', choices: [{ index: 0, delta: {}, finish_reason: tool ? 'tool_calls' : 'stop' }] },
  ];
  return new Response(chunks.map(x => `data: ${JSON.stringify(x)}\n\n`).join('') + 'data: [DONE]\n\n',
    { status: 200, headers: { 'content-type': 'text/event-stream' } });
}
