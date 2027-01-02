import { spawn } from 'node:child_process';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import { CONFIG, createRepository, ROOT } from './support.mjs';

/** Only ends a wait that will never finish: the whole suite at once is slow. */
const LIMIT_MS = 90_000;

export async function until(check, what) {
  const limit = Date.now() + LIMIT_MS;
  while (!check()) {
    if (Date.now() > limit) throw new Error(`passou do tempo: ${what}`);
    await sleep(100);
  }
}

export const withCountdown = (countdown, files, onFailure = {}) => ({
  ...files,
  'torvik.config.json': JSON.stringify({ ...CONFIG, onFailure: { countdown, ...onFailure } }),
});

const panels = new Set();
/** Only a complete frame: each one starts at the top and clears what is below. */
const lastFrame = (output) => output.slice(0, output.lastIndexOf('\x1b[J')).split('\x1b[H').at(-1);

/** The panel in a real terminal. */
export function openPanel(repository, env = {}) {
  const vik = path.join(ROOT, 'bin/torvik.mjs');
  const child = spawn('script', ['-qec', `stty cols 200; "${process.execPath}" "${vik}" watch`, '/dev/null'], {
    cwd: repository.dir,
    env: { ...repository.env(), TERM: 'xterm', ...env },
  });
  const panel = {
    output: '',
    code: null,
    press: (key) => child.stdin.write(key),
    /** Waits for a text drawn after the last call. */
    async see(text) {
      await until(() => panel.output.includes(text), `"${text}" em:\n${panel.output.slice(-3000)}`);
      panel.output = '';
    },
    /** Waits until it is on the screen now: a blocked test reads old frames first. */
    seeNow: (text) => until(() => lastFrame(panel.output).includes(text), `"${text}" na tela`),
  };
  child.stdout.on('data', (data) => (panel.output += data));
  panels.add(child);
  child.on('exit', (code) => {
    panel.code = code;
    panels.delete(child);
  });
  return panel;
}

/** Runs in the background, and always stops it and closes the panels at the end. */
export async function withRun(files, env, check, args = []) {
  const repository = createRepository(files);
  try {
    const { code, output } = repository.vik(['run', ...args], env);
    if (code !== 0) throw new Error(output);
    await check(repository);
  } finally {
    for (const child of panels) child.kill('SIGKILL');
    repository.vik(['stop']);
    repository.remove();
  }
}

export const isIdle = (repository) => repository.vik(['ps']).output.includes('Nenhuma');
export const isAsking = (repository) => repository.vik(['ps']).output.includes('esperando você');
