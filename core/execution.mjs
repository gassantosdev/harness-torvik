// Executions in the background: one per project, listed for the whole machine.
// Each project has one record, kept after the end so the panel can explain it.
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

export const LOG_FILE = '.ralph/execution.log';
export const PAUSE_FILE = '.ralph/pause';
const CORE = import.meta.dirname;
const STATE_DIR = path.join(
  process.env.XDG_STATE_HOME || path.join(homedir(), '.local/state'),
  'torvik/executions',
);
const STALE_LOCK_MS = 10_000;
const STOP_LIMIT_MS = 30_000;
const POLL_MS = 200;

const recordFile = (root) =>
  path.join(STATE_DIR, `${createHash('sha256').update(root).digest('hex').slice(0, 16)}.json`);

/** When the process started, or null if it ended. A PID alone may be reused. */
function startOf(pid) {
  try {
    if (existsSync('/proc/self/stat')) {
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
      const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
      return fields[0] === 'Z' ? null : fields[19];
    }
    const text = execFileSync('ps', ['-o', 'stat=,lstart=', '-p', String(pid)], {
      encoding: 'utf8',
      env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' },
    }).trim();
    return text.startsWith('Z') ? null : text.replace(/^\S+\s+/, '');
  } catch {
    return null;
  }
}

function readRecord(file) {
  try {
    const record = JSON.parse(readFileSync(file, 'utf8'));
    return { ...record, isRunning: startOf(record.pid) === record.start };
  } catch {
    return null;
  }
}

/** The last execution of a project, running or not. */
export const findExecution = (root) => readRecord(recordFile(root));

export function listRunning() {
  if (!existsSync(STATE_DIR)) return [];
  return readdirSync(STATE_DIR)
    .filter((name) => name.endsWith('.json'))
    .map((name) => readRecord(path.join(STATE_DIR, name)))
    .filter((record) => record?.isRunning && existsSync(record.root))
    .sort((a, b) => a.startedAt - b.startedAt);
}

export const isRoadmap = (file) =>
  existsSync(file) &&
  statSync(file).isFile() &&
  /^## Funcionalidades/m.test(readFileSync(file, 'utf8'));

/** Two terminals may start at the same moment: only one gets the folder. */
function withLock(root, action) {
  const lock = `${recordFile(root)}.lock`;
  mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 });
  if (existsSync(lock) && Date.now() - statSync(lock).mtimeMs > STALE_LOCK_MS) rmdirSync(lock);
  try {
    mkdirSync(lock);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    throw new Error('Outra execução está começando neste projeto.');
  }
  try {
    return action();
  } finally {
    rmdirSync(lock);
  }
}

/** Starts in its own session: closing the terminal does not reach it. */
export function startExecution(root, document, { openPr = false, env = {} } = {}) {
  return withLock(root, () => {
    if (findExecution(root)?.isRunning)
      throw new Error('Já há uma execução neste projeto. Use `vik watch` para ver ou `vik stop` para parar.');

    const file = recordFile(root);
    mkdirSync(path.join(root, '.ralph'), { recursive: true });
    rmSync(path.join(root, PAUSE_FILE), { force: true });
    const [command, ...args] = isRoadmap(path.join(root, document))
      ? [process.execPath, path.join(CORE, 'roadmap.mjs'), 'run']
      : ['bash', path.join(CORE, 'loop.sh')];
    const startedAt = Math.floor(Date.now() / 1000);
    const output = openSync(path.join(root, LOG_FILE), 'w');
    const child = spawn(command, [...args, document, ...(openPr ? ['--pr'] : [])], {
      cwd: root,
      detached: true,
      stdio: ['ignore', output, output],
      // Nobody is there to type a password.
      env: { ...process.env, ...env, GIT_TERMINAL_PROMPT: '0', TORVIK_RECORD: file },
    });
    closeSync(output);
    if (!child.pid) throw new Error(`Não consegui iniciar: ${command}.`);
    child.unref();

    const record = { root, pid: child.pid, start: startOf(child.pid), startedAt, document };
    writeFileSync(`${file}.tmp`, JSON.stringify(record), { mode: 0o600 });
    renameSync(`${file}.tmp`, file);
    return record;
  });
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
  while (findExecution(root)?.isRunning) {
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
