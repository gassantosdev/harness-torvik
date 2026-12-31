// Projects with something left for the user, and fake tools that answer as told.
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { isIdle, until, withCountdown } from './menu-support.mjs';
import { roadmapOf } from './roadmap-support.mjs';
import { createRepository, ROADMAP, ROOT } from './support.mjs';

export const docOf = (name) => `.harness/specs/fases-${name}.md`;
export const draftOf = (name) => `# Fases: ${name}\n\nStatus: rascunho\n\n## Fase 1: ${name}\n\n| 1.1 Exemplo | teste |\n`;
export const approve = (repository, name) => repository.write(docOf(name), draftOf(name).replace('rascunho', 'aprovada'));

/** Long enough to fail the test if anybody waits for an answer. */
export const patient = (files) => withCountdown('5m', files);
export const hasStarted = ({ dir }) => existsSync(path.join(dir, '.ralph/options.json'));
export const logOf = (repository) => repository.read('.ralph/execution.log');
export const finish = (repository) => until(() => isIdle(repository), 'terminar');

/** Beta is not approved, gama depends on it, and delta depends on nobody. */
export const FOUR = [['alfa', '—'], ['beta', '—'], ['gama', '2'], ['delta', '—']];

/** A roadmap with these drafts, and these lines in "Antes de começar". */
export function pendingFiles(features, { drafts = [], before = '' } = {}) {
  const files = roadmapOf(features);
  return {
    ...files,
    ...Object.fromEntries(drafts.map((name) => [docOf(name), draftOf(name)])),
    [ROADMAP]: `${files[ROADMAP]}${before && `\n## Antes de começar\n\n${before}\n\n## Fora do escopo\n\n- Nada disto aparece\n`}`,
  };
}

/** { gh: 'exit 4' } → a PATH where these commands do only that. */
export function fakeTools({ dir }, tools) {
  const bin = path.join(dir, '../bin');
  mkdirSync(bin, { recursive: true });
  for (const [name, script] of Object.entries(tools)) {
    writeFileSync(path.join(bin, name), `#!/usr/bin/env bash\n${script}\n`);
    chmodSync(path.join(bin, name), 0o755);
  }
  return { PATH: `${bin}:${process.env.PATH}` };
}

/** `vik` in a real terminal. */
export function openVik(repository, args, env = {}) {
  const command = [process.execPath, path.join(ROOT, 'bin/torvik.mjs'), ...args].map((part) => `"${part}"`).join(' ');
  const child = spawn('script', ['-qec', `stty cols 200; ${command}`, '/dev/null'], {
    cwd: repository.dir,
    env: { ...repository.env(), TERM: 'xterm', ...env },
  });
  const screen = { output: '', code: null, type: (text) => child.stdin.write(text), kill: () => child.kill('SIGKILL') };
  child.stdout.on('data', (data) => (screen.output += data));
  child.on('close', (code) => (screen.code = code));
  /** Waits for a text shown after the last call, and returns what came until then. */
  screen.see = async (text) => {
    await until(() => screen.output.includes(text), `"${text}" em:\n${screen.output}`);
    const { output } = screen;
    screen.output = '';
    return output;
  };
  screen.end = () => until(() => screen.code !== null, `o fim em:\n${screen.output}`);
  return screen;
}

/** Stops what was left running, whatever happens. */
export async function withPending(files, check) {
  const repository = createRepository(files);
  const screens = [];
  try {
    await check(repository, (args, env) => {
      screens.push(openVik(repository, args, env));
      return screens.at(-1);
    });
  } finally {
    for (const screen of screens) screen.kill();
    repository.vik(['stop']);
    repository.remove();
  }
}
