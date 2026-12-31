// Stands in for the Claude API, so the real Claude Code runs without quota. It
// dictates the tool calls; Claude Code decides what each one may do.
// Usage: node fake-api.mjs <request log> <port file>
import { appendFileSync, renameSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';

const [logFile, portFile] = process.argv.slice(2);
const call = (name, input) => ({ name, input });

// Hook and deny rule both refuse it. The hook runs first for Bash, so its message
// proves that it ran; without it, only the text of the deny rule would appear.
const NESTED_ENV = call('Bash', { command: 'cat config/.env', description: 'lê' });
const SUBAGENT_PROMPT = 'Pedido ao subagente do teste';
const SCRIPTS = {
  main: [
    call('Bash', { command: 'cat .env', description: 'lê' }),
    NESTED_ENV,
    call('Agent', {
      subagent_type: 'general-purpose',
      description: 'confere',
      prompt: SUBAGENT_PROMPT,
      run_in_background: false,
    }),
    call('Write', { file_path: 'feature.spec.ts', content: 'x\n' }),
  ],
  subagent: [NESTED_ENV],
  reviewer: [],
  other: [],
};
const ANSWERS = { main: 'pronto', subagent: 'OK', reviewer: 'APROVADO', other: 'ok' };

function roleOf({ system, tools, messages = [] }) {
  const text = JSON.stringify(system ?? '');
  // Only its own first message: the main session quotes the same text in the call.
  if (JSON.stringify(messages[0] ?? '').includes(SUBAGENT_PROMPT)) return 'subagent';
  if (text.includes('Você revisa uma fase')) return 'reviewer';
  return tools?.some(({ name }) => name === 'Write') ? 'main' : 'other';
}

const resultsOf = ({ messages = [] }) =>
  messages
    .flatMap(({ content }) => (Array.isArray(content) ? content : []))
    .filter(({ type }) => type === 'tool_result');

let count = 0;
function reply(request, response) {
  const role = roleOf(request);
  const results = resultsOf(request);
  appendFileSync(logFile, `${JSON.stringify({ role, results })}\n`);
  const step = SCRIPTS[role][results.length];
  count += 1;
  const block = step
    ? { type: 'tool_use', id: `toolu_${count}`, name: step.name, input: step.input }
    : { type: 'text', text: ANSWERS[role] };
  const message = {
    id: `msg_${count}`,
    type: 'message',
    role: 'assistant',
    model: request.model,
    content: [],
    stop_reason: null,
    stop_sequence: null,
    usage: { input_tokens: 1, output_tokens: 1 },
  };
  const stop = step ? 'tool_use' : 'end_turn';
  if (!request.stream) {
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ ...message, content: [block], stop_reason: stop }));
    return;
  }
  response.setHeader('content-type', 'text/event-stream');
  const send = (type, fields) =>
    response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`);
  send('message_start', { message });
  send('content_block_start', {
    index: 0,
    content_block: step ? { ...block, input: {} } : { type: 'text', text: '' },
  });
  send('content_block_delta', {
    index: 0,
    delta: step
      ? { type: 'input_json_delta', partial_json: JSON.stringify(step.input) }
      : { type: 'text_delta', text: block.text },
  });
  send('content_block_stop', { index: 0 });
  send('message_delta', {
    delta: { stop_reason: stop, stop_sequence: null },
    usage: { output_tokens: 1 },
  });
  send('message_stop', {});
  response.end();
}

const server = createServer((request, response) => {
  let body = '';
  request.on('data', (chunk) => (body += chunk));
  request.on('end', () => {
    if (!request.url.startsWith('/v1/messages')) {
      response.writeHead(404).end('{}');
    } else if (request.url.includes('count_tokens')) {
      response.end('{"input_tokens":1}');
    } else reply(JSON.parse(body), response);
  });
});
server.listen(0, '127.0.0.1', () => {
  writeFileSync(`${portFile}.new`, String(server.address().port));
  renameSync(`${portFile}.new`, portFile);
});
