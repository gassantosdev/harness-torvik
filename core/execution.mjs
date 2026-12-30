// Starts, pauses and stops executions in the background.
import { spawn } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import { claimRun, endRun, findRun, setProcess } from './runs.mjs';

export { findRun as findExecution, listRunning } from './runs.mjs';
export const LOG_FILE = '.ralph/execution.log';
export const PAUSE_FILE = '.ralph/pause';
const CORE = import.meta.dirname;
const STOP_LIMIT_MS = 30_000;
const POLL_MS = 200;

export const isRoadmap = (file) =>
  existsSync(file) &&
  statSync(file).isFile() &&
  /^## Funcionalidades/m.test(readFileSync(file, 'utf8'));

/** In its own session: closing the terminal does not reach it. */
function spawnDetached(root, document, { openPr, env }) {
  const [command, ...args] = isRoadmap(path.join(root, document))
    ? [process.execPath, path.join(CORE, 'roadmap.mjs'), 'run']
    : ['bash', path.join(CORE, 'loop.sh')];
  const output = openSync(path.join(root, LOG_FILE), 'w');
  const child = spawn(command, [...args, document, ...(openPr ? ['--pr'] : [])], {
    cwd: root,
    detached: true,
    stdio: ['ignore', output, output],
    // Nobody is there to type a password.
    env: { ...process.env, ...env, GIT_TERMINAL_PROMPT: '0' },
  });
  closeSync(output);
  // The error itself also comes as an event, after this function returns.
  child.on('error', () => {});
  if (!child.pid) throw new Error(`Não consegui iniciar: ${command}.`);
  child.unref();
  return child.pid;
}

export function startExecution(root, document, { openPr = false, env = {} } = {}) {
  const runId = claimRun(root, document, process.pid);
  try {
    mkdirSync(path.join(root, '.ralph'), { recursive: true });
    rmSync(path.join(root, PAUSE_FILE), { force: true });
    const pid = spawnDetached(root, document, { openPr, env: { ...env, TORVIK_RUN_ID: String(runId) } });
    setProcess(runId, pid);
  } catch (error) {
    endRun(runId, 'failure', error.message);
    throw error;
  }
}

/** The same signal as Ctrl+C, to the whole group: the loop saves and ends. */
export function requestStop({ pid }) {
  try {
    process.kill(-pid, 'SIGINT');
  } catch (error) {
    if (error.code !== 'ESRCH') throw error;
  }
}

/** False when it is still closing after the limit. */
export async function waitForEnd(root) {
  const limit = Date.now() + STOP_LIMIT_MS;
  while (findRun(root)?.isRunning) {
    if (Date.now() > limit) return false;
    await sleep(POLL_MS);
  }
  return true;
}

export function setPaused(root, paused) {
  const file = path.join(root, PAUSE_FILE);
  if (paused) writeFileSync(file, '');
  else rmSync(file, { force: true });
}
