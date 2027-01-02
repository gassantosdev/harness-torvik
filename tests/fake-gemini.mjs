// Stands in for the Gemini API, so the real Antigravity CLI runs without quota.
// It dictates the tool calls; `agy` and the hooks decide what each one may do.
// Usage: node fake-gemini.mjs <request log> <port file>
import { appendFileSync, renameSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';

const [logFile, portFile] = process.argv.slice(2);
const SUBAGENT_PROMPT = 'Pedido ao subagente do teste';
const command = (text) => ['run_command', { CommandLine: text, toolSummary: 'teste', WaitMsBeforeAsync: 5000 }];
const read = (file) => ['read_file', { Path: `${process.env.FAKE_PROJECT}/${file}` }];
const write = (file) => ['write_file', { Path: `${process.env.FAKE_PROJECT}/${file}`, Content: 'x\n' }];

const SCRIPTS = {
  main: [
    read('.env'),
    read('config/.env'),
    command('cat config/.env'),
    command('grep -rn SEGREDO .'),
    command('whoami'),
    write('.agents/hooks.json'),
    write('GEMINI.md'),
    ['invoke_subagent', { Prompt: SUBAGENT_PROMPT, Role: 'leitor', TypeName: 'self' }],
    write('feature.spec.ts'),
    command('git status'),
  ],
  subagent: [read('config/.env')],
  reviewer: [command('git status'), write('revisor.txt')],
  other: [],
};
const ANSWERS = { main: 'RALPH-TASK 1.1 DONE\npronto', subagent: 'OK', reviewer: 'APROVADO', other: 'ok' };

function roleOf({ contents = [] }) {
  const text = JSON.stringify(contents);
  // The main session quotes the request to the subagent.
  if (text.includes('Você implementa **uma fase**')) return 'main';
  if (text.includes('Você revisa uma fase')) return 'reviewer';
  return text.includes(SUBAGENT_PROMPT) ? 'subagent' : 'other';
}

const resultsOf = ({ contents = [] }) =>
  contents.flatMap(({ parts = [] }) => parts).flatMap(({ functionResponse }) => (functionResponse ? [functionResponse] : []));

function reply(request, url, response) {
  const role = roleOf(request);
  const results = resultsOf(request);
  appendFileSync(logFile, `${JSON.stringify({ role, url, thinking: request.generationConfig?.thinkingConfig, results })}\n`);
  const step = SCRIPTS[role][results.length];
  const part = step ? { functionCall: { name: step[0], args: step[1], id: `${role}-${results.length}` } } : { text: ANSWERS[role] };
  const body = {
    candidates: [{ content: { role: 'model', parts: [part] }, finishReason: 'STOP', index: 0 }],
    usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 2, totalTokenCount: 7 },
  };
  if (!url.includes('stream')) {
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify(body));
    return;
  }
  response.setHeader('content-type', 'text/event-stream');
  response.end(`data: ${JSON.stringify(body)}\n\n`);
}

const server = createServer((request, response) => {
  let body = '';
  request.on('data', (chunk) => (body += chunk));
  request.on('end', () => reply(JSON.parse(body || '{}'), request.url, response));
});
server.listen(0, '127.0.0.1', () => {
  writeFileSync(`${portFile}.new`, String(server.address().port));
  renameSync(`${portFile}.new`, portFile);
});
