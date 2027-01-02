// Runs one session of the agent, with the command line of its provider.
//
// Called by loop.sh, under `timeout` and from the root of the project:
//   agent-session.mjs <implement|review> <model> <effort or ""> <budget or ""> <prompt> [allowed command...]
//   agent-session.mjs --describe   prints what the loop needs to know about the provider
// The rules come in TORVIK_RULES, as read when the loop started.
import { spawn } from 'node:child_process';
import { constants } from 'node:os';
import { createInterface } from 'node:readline';

import { providerOf } from './providers/index.mjs';

/** Times a session goes on after a command without permission ended it. */
const MAX_CUTS = 3;

const provider = providerOf();
let child = null;
let isStopping = false;
// `timeout` signals the whole group: the agent closes by itself, and this process waits for it.
for (const signal of ['SIGINT', 'SIGTERM'])
  process.on(signal, () => {
    isStopping = true;
    child?.kill(signal);
  });

/** Resolves with the exit code and what was written on stderr. */
function start(args, env, onLine) {
  return new Promise((resolve) => {
    let stderr = '';
    child = spawn(provider.binary(), args, { stdio: onLine ? ['ignore', 'pipe', 'pipe'] : 'inherit', env });
    child.on('error', ({ message }) => {
      console.error(message);
      resolve({ code: 1, stderr: message });
    });
    child.on('close', (code, signal) => resolve({ code: code ?? 128 + constants.signals[signal], stderr }));
    if (!onLine) return;
    createInterface({ input: child.stdout }).on('line', onLine);
    child.stderr.setEncoding('utf8').on('data', (text) => {
      stderr += text;
      process.stderr.write(text);
    });
  });
}

const print = (event) => process.stdout.write(`${JSON.stringify(event)}\n`);

/** Translates the stream, and goes on when the session was cut in silence. */
async function translate({ args, stream, goOn }, env) {
  for (let cuts = 0; ; cuts += 1) {
    const reader = stream();
    const { code, stderr } = await start(args, env, (line) => reader.read(line).forEach(print));
    if (reader.isCut && reader.conversation && cuts < MAX_CUTS && !isStopping) {
      args = goOn(reader.conversation);
      continue;
    }
    const result = reader.end(stderr);
    if (result) print(result);
    return code;
  }
}

async function main([role, model, effort, budget, prompt, ...allowed]) {
  const { TORVIK_RULES, ...inherited } = process.env;
  const session = provider.session({ role, model, effort, budget, prompt, allowed, rules: JSON.parse(TORVIK_RULES) });
  const env = { ...inherited, TORVIK_PROJECT_DIR: process.cwd(), ...session.env };
  try {
    return session.stream ? await translate(session, env) : (await start(session.args, env)).code;
  } finally {
    session.close?.();
  }
}

if (process.argv[2] === '--describe') {
  const { id, label, hasCost, signature } = provider;
  console.log(JSON.stringify({ id, label, hasCost, signature, binary: provider.binary() }));
}
else process.exitCode = await main(process.argv.slice(2));
