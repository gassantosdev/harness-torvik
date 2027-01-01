// What the panel and `tvk ps` show, read from the database.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { database } from './database.mjs';
import { isRoadmap, originalOf, titleOf } from './document.mjs';
import { capitalize } from './names.mjs';
import { openQuestion } from './questions.mjs';

const PAUSE_FILE = '.ralph/pause';

const FEATURES = `SELECT features.id, features.doc, features.name, features.position, features.status, features.reason,
    (SELECT count(*) FROM phases JOIN tasks ON tasks.phase_id = phases.id
     WHERE phases.feature_id = features.id AND phases.status <> 'removed') AS total,
    (SELECT count(*) FROM phases JOIN tasks ON tasks.phase_id = phases.id
     WHERE phases.feature_id = features.id AND phases.status <> 'removed' AND tasks.status = 'done') AS done,
    (SELECT sum(coalesce(attempts.ended_at, :now) - attempts.started_at) FROM attempts
     JOIN phases ON phases.id = attempts.phase_id WHERE phases.feature_id = features.id) AS ms,
    (SELECT sum(steps.cost_usd) FROM steps JOIN attempts ON attempts.id = steps.attempt_id
     JOIN phases ON phases.id = attempts.phase_id WHERE phases.feature_id = features.id) AS usd
  FROM features JOIN projects ON projects.id = features.project_id
  WHERE projects.id = :project`;

/** The features of the roadmap in view, or the one of the document that is running. */
function readFeatures(db, { projectId, root, document }, now) {
  const parameters = { now, project: projectId };
  const inRoadmap = isRoadmap(path.join(root, document));
  const rows = inRoadmap
    ? db.prepare(`${FEATURES} AND features.position IS NOT NULL ORDER BY features.position`).all(parameters)
    : db.prepare(`${FEATURES} AND features.doc = :doc`).all({ ...parameters, doc: path.normalize(originalOf(document)) });
  return rows.map((row) => ({ ...row, number: inRoadmap ? row.position : 1, title: titleOf(row.doc, root) }));
}

const readPhases = (db, featureId) =>
  db
    .prepare(`SELECT id, number, title, status FROM phases WHERE feature_id = ? AND status <> 'removed' ORDER BY number`)
    .all(featureId)
    .map((phase) => ({
      ...phase,
      title: capitalize(phase.title),
      tasks: db.prepare('SELECT code, title, status FROM tasks WHERE phase_id = ? ORDER BY id').all(phase.id),
    }));

/** Of every run: a resumed phase still shows what happened before. */
const readAttempts = (db, featureId) =>
  db
    .prepare(
      `SELECT attempts.*, phases.number AS phase FROM attempts JOIN phases ON phases.id = attempts.phase_id
       WHERE phases.feature_id = ? ORDER BY attempts.id`,
    )
    .all(featureId);

/** What did not go on, with the reason of the last rejection. */
const readFailures = (db, features) =>
  features
    .filter(({ status }) => status === 'failed')
    .map(({ id, name, title, doc, reason }) => ({
      name,
      title,
      doc,
      reason,
      rejection: readAttempts(db, id).findLast(({ status }) => status !== 'running' && status !== 'approved')?.reason ?? null,
    }));

/** Tried again from the menu, the count goes on: 4 of 6. */
export const attemptLimit = (number, max) => Math.ceil(number / max) * max;

/** The last moment that a run gave a sign of life. */
export const lastActivity = (db, runId) =>
  db
    .prepare(
      `SELECT max(at) AS at FROM (
         SELECT started_at AS at FROM runs WHERE id = :run
         UNION ALL SELECT max(started_at, coalesce(ended_at, 0)) FROM attempts WHERE run_id = :run
         UNION ALL SELECT max(steps.started_at, coalesce(steps.ended_at, 0)) FROM steps
           JOIN attempts ON attempts.id = steps.attempt_id WHERE attempts.run_id = :run)`,
    )
    .get({ run: runId }).at;

/** Null while there is nothing to show: the run is still being prepared. */
export function readProgress(execution) {
  if (execution.maxAttempts === null) return null;
  const db = database();
  const { id: runId, root, isRunning } = execution;
  const now = isRunning ? Date.now() : (execution.endedAt ?? lastActivity(db, runId));
  const features = readFeatures(db, execution, now);
  const last = db
    .prepare(
      `SELECT phases.feature_id AS feature FROM attempts JOIN phases ON phases.id = attempts.phase_id
       WHERE attempts.run_id = ? ORDER BY attempts.id DESC LIMIT 1`,
    )
    .get(runId);
  const current =
    features.find(({ status }) => status === 'running') ?? features.find(({ id }) => id === last?.feature) ??
    features.find(({ status }) => status === 'failed') ?? features.at(-1);
  if (!current) return null;
  // Killed by force: the database still says that it is running.
  if (!isRunning && current.status === 'running') current.status = 'failed';

  const phases = readPhases(db, current.id);
  const attempts = readAttempts(db, current.id);
  const attempt = attempts.findLast(({ run_id }) => run_id === runId) ?? null;
  const steps = attempt ? db.prepare('SELECT * FROM steps WHERE attempt_id = ? ORDER BY id').all(attempt.id) : [];
  const phase =
    phases.find(({ number }) => number === attempt?.phase) ?? phases.find(({ status }) => status !== 'done') ?? phases.at(-1);
  const question = isRunning ? openQuestion(runId) : null;
  const step = steps.findLast(({ status }) => status === 'running') ?? null;
  return {
    now,
    features,
    current,
    phases,
    phase,
    attempts,
    attempt,
    session: steps.findLast(({ kind }) => kind !== 'check') ?? null,
    step,
    question: question ? { ...question, title: titleOf(question.doc, root) } : null,
    failures: readFailures(db, features),
    isPaused: isRunning && !step && existsSync(path.join(root, PAUSE_FILE)),
    done: features.reduce((sum, { done }) => sum + done, 0),
    total: features.reduce((sum, { total }) => sum + total, 0),
  };
}

export const percentOf = ({ done, total }) => (total > 0 ? Math.round((done / total) * 100) : 0);

/** For `tvk ps`: the columns of one project. */
export function summaryOf(execution) {
  const progress = readProgress(execution);
  if (!progress) return { feature: '-', phase: '-', status: 'preparando', percent: '-' };
  const { attempt, step, current, phases, phase, isPaused } = progress;
  const activity = { implement: 'implementando', check: 'conferindo', review: 'revisando' }[step?.kind];
  let status = activity ?? (attempt?.status === 'running' ? 'entre etapas' : 'preparando');
  if (isPaused) status = 'pausado';
  if (execution.waitingUntil) status = 'esperando cota';
  if (progress.question) status = 'esperando você';
  return {
    feature: current.title,
    phase: `fase ${phases.indexOf(phase) + 1} de ${phases.length}`,
    status,
    percent: `${percentOf(progress)}%`,
  };
}

/** The stream of the agent stays in the project: the database has no conversation. */
export function streamOf({ root }, { session, attempt, phase }) {
  if (!session) return '';
  const folder = path.join(root, readIfExists(path.join(root, '.ralph/current')).trim());
  const role = session.kind === 'review' ? 'revisao' : 'tentativa';
  return path.join(folder, `fase-${phase.number}-${role}-${attempt.number}.stream.jsonl`);
}

export const readIfExists = (file) => (existsSync(file) ? readFileSync(file, 'utf8') : '');
