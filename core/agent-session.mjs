// Runs one session of the agent, with the command line of its provider.
//
// Called by loop.sh, under `timeout` and from the root of the project:
//   agent-session.mjs <implement|review> <model> <budget or ""> <prompt> [allowed command...]
//   agent-session.mjs --binary   prints the command of the provider
// The rules come in TORVIK_RULES, as read when the loop started.
import { spawn } from 'node:child_process';
import { constants } from 'node:os';

import { providerOf } from './providers/index.mjs';

if (process.argv[2] === '--binary') {
  console.log(providerOf().binary());
  process.exit();
}

const [role, model, budget, prompt, ...allowed] = process.argv.slice(2);
const { TORVIK_RULES, ...inherited } = process.env;
const provider = providerOf();
const { args, env } = provider.session({ role, model, budget, prompt, allowed, rules: JSON.parse(TORVIK_RULES) });

const child = spawn(provider.binary(), args, { stdio: 'inherit', env: { ...inherited, ...env } });
// `timeout` signals the whole group: the agent closes by itself, and this process waits for it.
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
child.on('error', ({ message }) => {
  console.error(message);
  process.exitCode = 1;
});
child.on('exit', (code, signal) => {
  process.exitCode = code ?? 128 + constants.signals[signal];
});
