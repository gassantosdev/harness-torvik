// Who is running: at most one execution per project.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { loadConfig } from './config.mjs';
import { database, transaction } from './database.mjs';
import { projectNameOf } from './names.mjs';
import { lastActivity } from './progress.mjs';

export const ALREADY_RUNNING = 'Já há uma execução neste projeto. Use `tvk watch` para ver ou `tvk stop` para parar.';
const CONFIG_LOCKED = 'Há uma execução neste projeto, e mudar a configuração agora a interromperia. Espere o fim ou use `tvk stop`.';
/** The words of loop.sh, which may come after the name of the feature. */
export const STOPPED_BY_USER = 'parado pelo usuário.';

const RUN_COLUMNS = `SELECT runs.id, runs.pid, runs.pid_start, runs.document, runs.started_at, runs.ended_at,
    runs.status, runs.message, runs.max_attempts, runs.waiting_until, runs.project_id, projects.root, projects.name AS project
  FROM runs JOIN projects ON projects.id = runs.project_id`;

/** When the process started, or null if it ended. */
export function startOf(pid) {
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

const describe = (row) => ({
  id: row.id,
  root: row.root,
  project: row.project,
  pid: row.pid,
  document: row.document,
  projectId: row.project_id,
  startedAtMs: row.started_at,
  endedAt: row.ended_at,
  status: row.status,
  message: row.message,
  isStoppedByUser: row.message?.endsWith(STOPPED_BY_USER) ?? false,
  maxAttempts: row.max_attempts,
  waitingUntil: row.waiting_until,
  isRunning: row.ended_at === null && row.pid_start !== null && startOf(row.pid) === row.pid_start,
});

/** The last execution of a project, running or not. */
export function findRun(root) {
  const row = database().prepare(`${RUN_COLUMNS} WHERE projects.root = ? ORDER BY runs.id DESC LIMIT 1`).get(root);
  return row ? describe(row) : null;
}

export const listRunning = () =>
  database()
    .prepare(`${RUN_COLUMNS} WHERE runs.ended_at IS NULL ORDER BY runs.started_at`)
    .all()
    .map(describe)
    .filter(({ isRunning, root }) => isRunning && existsSync(root));

/** Closes what was open: after the end of a run nothing is still running. */
export function closeAttempts(db, runId, message, now = Date.now()) {
  db.prepare(
    `UPDATE steps SET status = 'stopped', ended_at = ?
     WHERE status = 'running' AND attempt_id IN (SELECT id FROM attempts WHERE run_id = ?)`,
  ).run(now, runId);
  db.prepare(
    `UPDATE phases SET status = 'failed'
     WHERE status = 'running' AND id IN (SELECT phase_id FROM attempts WHERE run_id = ?)`,
  ).run(runId);
  db.prepare(
    `UPDATE attempts SET status = 'stopped', reason = ?, ended_at = ? WHERE status = 'running' AND run_id = ?`,
  ).run(message, now, runId);
}

function close(db, runId, status, message, now = Date.now()) {
  closeAttempts(db, runId, message, now);
  db.prepare(
    `UPDATE features SET status = 'failed'
     WHERE status = 'running' AND project_id = (SELECT project_id FROM runs WHERE id = ?)`,
  ).run(runId);
  db.prepare('UPDATE runs SET status = ?, message = ?, ended_at = ?, waiting_until = NULL WHERE id = ? AND ended_at IS NULL').run(
    status,
    message,
    now,
    runId,
  );
}

export function endRun(runId, status, message) {
  const db = database();
  transaction(db, () => close(db, runId, status, message));
}

const usesProjectId = (root, projectId) => {
  try {
    return JSON.parse(readFileSync(path.join(root, 'torvik.config.json'), 'utf8')).projectId === projectId;
  } catch {
    return false;
  }
};

/** The ID follows the project when its folder moves, but two folders can't share it. */
export function saveProject(db, config, root) {
  const { projectId } = config;
  const known = db.prepare('SELECT root FROM projects WHERE id = ?').get(projectId);
  if (known && known.root !== root && usesProjectId(known.root, projectId))
    throw new Error(`O projectId "${projectId}" já é usado em ${known.root}. Troque o deste projeto no torvik.config.json.`);
  db.prepare(
    `INSERT INTO projects (id, name, root) VALUES (?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET name = excluded.name, root = excluded.root`,
  ).run(projectId, projectNameOf(config, root), root);
}

/** Registers the execution, or refuses it. One left by a dead process is closed. */
export function claimRun(root, document, pid) {
  const config = loadConfig(root);
  const { projectId } = config;
  const db = database();
  return transaction(db, () => {
    const open = db
      .prepare(`${RUN_COLUMNS} WHERE runs.ended_at IS NULL AND (projects.id = ? OR projects.root = ?)`)
      .all(projectId, root)
      .map(describe);
    if (open.some(({ isRunning }) => isRunning))
      throw new Error(ALREADY_RUNNING);
    // Not now: it may have died days ago.
    for (const { id } of open) close(db, id, 'interrupted', 'A execução foi interrompida.', lastActivity(db, id));

    saveProject(db, config, root);
    const { lastInsertRowid } = db
      .prepare(
        `INSERT INTO runs (project_id, document, pid, pid_start, status, started_at)
         VALUES (?, ?, ?, ?, 'running', ?)`,
      )
      .run(projectId, document, pid, startOf(pid), Date.now());
    return Number(lastInsertRowid);
  });
}

/** For the commands that change what the loop protects. A paused run is still running. */
export function refuseWhileRunning(root) {
  if (findRun(root)?.isRunning) throw new Error(CONFIG_LOCKED);
}

/** The transaction keeps `claimRun` out: no run starts between the check and the writing. */
export function writeWhileIdle(root, write) {
  transaction(database(), () => {
    if (findRun(root)?.isRunning) throw new Error(`${CONFIG_LOCKED} Esta alteração não foi gravada.`);
    write();
  });
}

/** For the panel: the wait for the quota goes on even if this is not recorded. */
export function setWaiting(runId, until) {
  try {
    const db = database();
    transaction(db, () => db.prepare('UPDATE runs SET waiting_until = ? WHERE id = ?').run(until, runId));
  } catch (error) {
    console.log(`aviso: o banco não registrou a espera: ${error.message}`);
  }
}

/** The command claims the run and then hands it to the process it started. */
export function setProcess(runId, pid) {
  const db = database();
  transaction(db, () =>
    db.prepare('UPDATE runs SET pid = ?, pid_start = ? WHERE id = ?').run(pid, startOf(pid), runId),
  );
}
