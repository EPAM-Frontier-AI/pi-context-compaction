// Explicitly injected into Pi's native clients; never reaches a network. Serves two real API kinds from one script:
// OpenAI chat completions (`/v1/chat/completions`) and Anthropic messages (`/v1/messages`).
// TEST_PLAN is a comma list, one letter per task request (summary requests do not count; past the end it answers
// "Done."): b = call build_history, c = call collapse_context, r = call retrieve_context, f = final answer.
import { appendFileSync } from 'node:fs';
let taskCalls = 0, selectedResult, holderId;

const text = value => JSON.stringify(value ?? {});
const labelOf = message => (text(message).match(/\[id:([^\]]+)\]/) ?? [])[1];
// Works for both wire formats: the assistant message that owns a tool call, and the message that answers it.
const ownerOf = (messages, id) => messages.find(m => m.role === 'assistant' && text(m).includes(`"id":"${id}"`));
const answerOf = (messages, id) => messages.find(m => new RegExp(`"(?:tool_call_id|tool_use_id)":"${id}"`).test(text(m)));
const pairOf = (messages, id) => ({ start: labelOf(ownerOf(messages, id)), end: labelOf(answerOf(messages, id)) });

function collapseArgs(messages, calls) {
  const scenario = process.env.TEST_SCENARIO;
  let range;
  if (calls === 2) range = pairOf(messages, 'tc-1');
  else if (calls === 4) range = pairOf(messages, 'tc-2');
  else if ((scenario === 'two' || scenario === 'holder') && calls === 5) range = pairOf(messages, 'tc-3');
  else if (scenario === 'carry' && calls === 5) {
    // The second range starts at the holder of the first summary, so its archive must be carried forward.
    const holder = messages.find(m => text(m).includes('[archived ids:') && text(m).includes(selectedResult));
    range = { start: labelOf(holder), end: pairOf(messages, 'tc-3').end };
  }
  if (!range?.start || !range?.end) throw new Error('test labels omitted fixture range');
  if (calls === 2 || calls === 4) selectedResult = range.end;
  if (calls === 4) holderId = range.start;
  return { start_id: range.start, end_id: range.end, summary: 'Recovered summary' };
}

function sse(events) { return events.map(([name, data]) => (name ? `event: ${name}\n` : '') + `data: ${JSON.stringify(data)}\n\n`).join(''); }

function openAIResponse({ tool, answer, usage }) {
  const delta = tool ? { tool_calls: [{ index: 0, id: tool.id, type: 'function', function: { name: tool.name, arguments: JSON.stringify(tool.args) } }] } : { content: answer };
  const base = { id: 'fixture', object: 'chat.completion.chunk', created: 1, model: 'fixture' };
  const body = sse([[null, { ...base, choices: [{ index: 0, delta, finish_reason: null }] }],
    [null, { ...base, choices: [{ index: 0, delta: {}, finish_reason: tool ? 'tool_calls' : 'stop' }],
      usage: { prompt_tokens: usage, completion_tokens: 5, total_tokens: usage + 5 } }]]) + 'data: [DONE]\n\n';
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

function anthropicResponse({ tool, answer, usage }) {
  const block = tool ? { type: 'tool_use', id: tool.id, name: tool.name, input: {} } : { type: 'text', text: '' };
  const delta = tool ? { type: 'input_json_delta', partial_json: JSON.stringify(tool.args) } : { type: 'text_delta', text: answer };
  const body = sse([
    ['message_start', { type: 'message_start', message: { id: 'm1', type: 'message', role: 'assistant', model: 'fixture', content: [], stop_reason: null,
      usage: { input_tokens: usage, output_tokens: 1 } } }],
    ['content_block_start', { type: 'content_block_start', index: 0, content_block: block }],
    ['content_block_delta', { type: 'content_block_delta', index: 0, delta }],
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    ['message_delta', { type: 'message_delta', delta: { stop_reason: tool ? 'tool_use' : 'end_turn' }, usage: { input_tokens: usage, output_tokens: 5 } }],
    ['message_stop', { type: 'message_stop' }]]);
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

export async function offlineFetch(input, init) {
  const request = input instanceof Request ? input : new Request(input, init);
  if (!request.url.startsWith('http://127.0.0.1:9/')) throw new Error('test refused non-local endpoint');
  const body = await request.text();
  const bodyObject = JSON.parse(body);
  appendFileSync(process.env.TEST_FETCH_TRACE, JSON.stringify({ url: request.url, body: bodyObject, auth: request.headers.has('authorization') || request.headers.has('x-api-key') }) + '\n');
  const anthropic = request.url.includes('/v1/messages');
  const summary = body.includes('You are a context summarization assistant');
  const usage = Math.ceil(body.length / 4); // the request's size stands in for the provider's reported prompt tokens
  if (summary && process.env.TEST_FAIL_SUMMARY === '1') return new Response('{"error":{"message":"scripted summary failure"}}', { status: 400, headers: { 'content-type': 'application/json' } });
  const respond = anthropic ? anthropicResponse : openAIResponse;
  if (summary) return respond({ answer: 'Summary.', usage });
  taskCalls++;
  const step = (process.env.TEST_PLAN ?? '').split(',')[taskCalls - 1] ?? 'f';
  const name = { b: 'build_history', c: 'collapse_context', r: 'retrieve_context' }[step];
  if (!name) return respond({ answer: 'Done.', usage });
  const args = name === 'collapse_context' ? collapseArgs(bodyObject.messages, taskCalls)
    : name === 'retrieve_context' ? { id: process.env.TEST_SCENARIO === 'holder' && taskCalls === 6 ? holderId : selectedResult ?? 'not-archived' } : {};
  return respond({ tool: { id: `tc-${taskCalls}`, name, args }, usage });
}
