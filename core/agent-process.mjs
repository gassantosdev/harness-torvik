// The agent of a loop killed by force goes on writing in the project.
//
// Called by loop.sh, from the root of the project:
//   agent-process.mjs record <pid>   the agent that just started
//   agent-process.mjs stop           ends the one left behind, if there is one
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { startOf } from './runs.mjs';

const FILE = '.ralph/agent.json';
const POLL_MS = 100;
const POLLS = 50;

/** `timeout` leads the group of the agent. False when nobody is left in it. */
function signalGroup(pid, signal) {
  try {
    process.kill(-pid, signal);
    return true;
  } catch {
    return false;
  }
}

export function stopOrphanAgent() {
  if (!existsSync(FILE)) return;
  let agent = {};
  try {
    agent = JSON.parse(readFileSync(FILE, 'utf8'));
  } catch {
    // Cut while being written: there is no process to look for.
  }
  rmSync(FILE, { force: true });
  const { pid, start } = agent;
  if (!Number.isInteger(pid) || pid <= 1 || !start || startOf(pid) !== start) return;

  console.log('[ralph] Encerrando o agente que ficou da execução anterior.');
  signalGroup(pid, 'SIGTERM');
  for (let i = 0; i < POLLS && signalGroup(pid, 0); i += 1)
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, POLL_MS);
  signalGroup(pid, 'SIGKILL');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [command, pid] = process.argv.slice(2);
  if (command === 'record') writeFileSync(FILE, JSON.stringify({ pid: Number(pid), start: startOf(Number(pid)) }));
  else stopOrphanAgent();
}
