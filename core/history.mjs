// Records the plan, the attempts, the steps and their costs in the database.
//
// Called by loop.sh, from the root of the project:
//   history.mjs start <pid> <document>          prints the ID of the run
//   history.mjs event <document>                one event of the loop, on stdin
//   history.mjs end <document> <status> <message>
//   history.mjs fingerprint                     two hashes: of the history, and of what the user may change
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { database, transaction } from './database.mjs';
import { slugOf } from './document.mjs';
import { failedCommands, reviewReasons } from './reasons.mjs';
import { claimRun, closeAttempts, endRun } from './runs.mjs';

const readText = (file) => (existsSync(file) ? readFileSync(file, 'utf8') : '');

export function projectOf(db, runId) {
  const run = db.prepare('SELECT project_id FROM runs WHERE id = ?').get(runId);
  if (!run) throw new Error(`a execução ${runId} não está no banco`);
  return run.project_id;
}

/** Without a reason, a feature that failed keeps the one it has. */
const setFeature = (db, projectId, doc, status, reason = null) =>
  db
    .prepare(
      `UPDATE features SET status = :status,
         reason = CASE WHEN :status = 'failed' THEN coalesce(:reason, reason) ELSE :reason END
       WHERE project_id = :projectId AND doc = :doc`,
    )
    .run({ status, reason, projectId, doc });

const setMaxAttempts = (db, runId, maxAttempts) =>
  db.prepare('UPDATE runs SET max_attempts = ? WHERE id = ?').run(maxAttempts, runId);

/** The features of a roadmap that the panel shows: [{ doc, name, position, deps, status, phases }]. */
export function savePlan(runId, features, maxAttempts) {
  const db = database();
  transaction(db, () => {
    const projectId = projectOf(db, runId);
    setMaxAttempts(db, runId, maxAttempts);
    // One taken out of the roadmap, or of a package already delivered, keeps its history without a place in the panel.
    db.prepare('UPDATE features SET position = NULL WHERE project_id = ?').run(projectId);
    const save = db.prepare(
      `INSERT INTO features (project_id, doc, name, position, depends_on, status) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (project_id, doc) DO UPDATE SET name = excluded.name, position = excluded.position,
         depends_on = excluded.depends_on, status = excluded.status RETURNING id`,
    );
    for (const { doc, name, position, deps, status, phases } of features)
      savePhases(db, save.get(projectId, doc, name, position, JSON.stringify(deps), status).id, phases);
  });
}

export function saveFeatureStatus(runId, doc, status, reason) {
  const db = database();
  transaction(db, () => setFeature(db, projectOf(db, runId), doc, status, reason));
}

export function featureReason(runId, doc) {
  const db = database();
  return db.prepare('SELECT reason FROM features WHERE project_id = ? AND doc = ?').get(projectOf(db, runId), doc)?.reason ?? null;
}

function saveTasks(db, phaseId, tasks, isDone) {
  const save = db.prepare(
    `INSERT INTO tasks (phase_id, code, title) VALUES (?, ?, ?)
     ON CONFLICT (phase_id, code) DO UPDATE SET title = excluded.title`,
  );
  for (const { id, title } of tasks) save.run(phaseId, id, title);
  db.prepare('DELETE FROM tasks WHERE phase_id = ? AND code NOT IN (SELECT value FROM json_each(?))').run(
    phaseId,
    JSON.stringify(tasks.map(({ id }) => id)),
  );
  // Git decides: a task of a phase that is no longer committed is not done.
  db.prepare(isDone ? `UPDATE tasks SET status = 'done' WHERE phase_id = ?` : `UPDATE tasks SET status = 'pending' WHERE phase_id = ? AND status = 'done'`).run(phaseId);
}

function saveDocument({ db, runId, projectId, doc }, { phases, maxAttempts }) {
  setMaxAttempts(db, runId, maxAttempts);
  const { id: featureId } = db
    .prepare(
      `INSERT INTO features (project_id, doc, name, status) VALUES (?, ?, ?, 'running')
       ON CONFLICT (project_id, doc) DO UPDATE SET status = 'running' RETURNING id`,
    )
    .get(projectId, doc, slugOf(doc));
  savePhases(db, featureId, phases);
}

/** The document as it is now. A phase taken out of it keeps its attempts. */
function savePhases(db, featureId, phases) {
  db.prepare(`UPDATE phases SET status = 'removed' WHERE feature_id = ? AND number NOT IN (SELECT value FROM json_each(?))`).run(
    featureId,
    JSON.stringify(phases.map(({ n }) => n)),
  );
  const save = db.prepare(
    `INSERT INTO phases (feature_id, number, title, status) VALUES (?, ?, ?, ?)
     ON CONFLICT (feature_id, number) DO UPDATE SET title = excluded.title, status = excluded.status RETURNING id`,
  );
  for (const { n, title, tasks, isDone = false } of phases)
    saveTasks(db, save.get(featureId, n, title, isDone ? 'done' : 'pending').id, tasks, isDone);
}

function phaseIdOf({ db, projectId, doc }, number) {
  const phase = db
    .prepare(
      `SELECT phases.id FROM phases JOIN features ON features.id = phases.feature_id
       WHERE features.project_id = ? AND features.doc = ? AND phases.number = ?`,
    )
    .get(projectId, doc, number);
  if (!phase) throw new Error(`a fase ${number} de ${doc} não está no banco`);
  return phase.id;
}

function attemptIdOf(context, number) {
  const attempt = context.db
    .prepare('SELECT id FROM attempts WHERE run_id = ? AND phase_id = ? ORDER BY id DESC LIMIT 1')
    .get(context.runId, phaseIdOf(context, number));
  if (!attempt) throw new Error(`a fase ${number} não tem tentativa`);
  return attempt.id;
}

function savePhase(context, { n, status, attempt, spec = null }) {
  const { db, runId } = context;
  const phaseId = phaseIdOf(context, n);
  const isDone = status === 'done' || status === 'skipped';
  db.prepare('UPDATE phases SET status = ? WHERE id = ?').run(isDone ? 'done' : status, phaseId);
  if (isDone) db.prepare(`UPDATE tasks SET status = 'done' WHERE phase_id = ?`).run(phaseId);
  if (status === 'running')
    db.prepare(`INSERT INTO attempts (run_id, phase_id, number, status, started_at, spec_hash) VALUES (?, ?, ?, 'running', ?, ?)`).run(
      runId,
      phaseId,
      attempt,
      Date.now(),
      spec,
    );
  if (status === 'done')
    db.prepare(`UPDATE attempts SET status = 'approved', ended_at = ? WHERE id = ?`).run(Date.now(), attemptIdOf(context, n));
}

const openStep = (context, n, kind, name) =>
  context.db
    .prepare(`INSERT INTO steps (attempt_id, kind, name, status, started_at, provider) VALUES (?, ?, ?, 'running', ?, ?)`)
    .run(attemptIdOf(context, n), kind, name, Date.now(), kind === 'check' ? null : (process.env.RALPH_PROVIDER ?? null));

/** Sets the fields of the last step with this name. */
function updateStep(context, n, name, { status, usd = null, tokens = null, session = null }) {
  context.db
    .prepare(
      `UPDATE steps SET status = ?, ended_at = coalesce(ended_at, ?), cost_usd = coalesce(?, cost_usd),
         tokens = coalesce(?, tokens),
         session_id = coalesce(?, session_id)
       WHERE id = (SELECT max(id) FROM steps WHERE attempt_id = ? AND name = ?)`,
    )
    .run(status, Date.now(), usd, tokens, session, attemptIdOf(context, n), name);
}

/** What the main agent says it finished: only the approval confirms it. */
function saveReportedTasks(context, n, stream) {
  const phaseId = phaseIdOf(context, n);
  const save = context.db.prepare(
    `UPDATE tasks SET status = 'unconfirmed' WHERE phase_id = ? AND code = ? AND status = 'pending'`,
  );
  for (const line of readText(stream).split('\n')) {
    if (!line.includes('RALPH-TASK')) continue;
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    if (event?.type !== 'assistant' || event.parent_tool_use_id) continue;
    for (const { type, text } of event.message?.content ?? []) {
      if (type !== 'text') continue;
      for (const [, code] of text.matchAll(/^RALPH-TASK\s+([\d.]+)\s+DONE\s*$/gm)) save.run(phaseId, code);
    }
  }
}

/** The end of a session. A review still waits for its verdict. */
function saveSession(context, { n, role, status, usd, tokens, session, file }) {
  updateStep(context, n, role, {
    status: role === 'review' && status === 'pass' ? 'running' : status,
    usd: usd === '' ? null : Number(usd),
    tokens: tokens ? Number(tokens) : null,
    session: session || null,
  });
  if (role === 'implement') saveReportedTasks(context, n, file);
}

function saveCheck(context, { n, name, status }) {
  if (name === 'revisor') {
    if (status !== 'run') updateStep(context, n, 'review', { status });
  } else if (status === 'run') openStep(context, n, 'check', name);
  else updateStep(context, n, name, { status });
}

function reasonOf({ kind, file }) {
  if (kind === 'no-test') return 'não há teste novo ou alterado que comprove a fase';
  const text = readText(file);
  if (kind === 'checks') return failedCommands(text).map((command) => `checagem: ${command} falhou`).join(' | ');
  let result = '';
  try {
    result = String(JSON.parse(text).result ?? '');
  } catch {
    // Missing or cut file: the reason says that there is none.
  }
  return reviewReasons(result).map((reason) => `revisor: ${reason}`).join(' | ');
}

const saveRejection = (context, event) =>
  context.db
    .prepare(`UPDATE attempts SET status = 'rejected', reason = ?, report = ?, ended_at = ? WHERE id = ?`)
    .run(reasonOf(event), event.file || null, Date.now(), attemptIdOf(context, event.n));

const saveWorkRef = (context, { n, ref, step }) =>
  context.db
    .prepare('UPDATE attempts SET work_ref = ?, resume_step = ? WHERE id = ?')
    .run(ref, step || null, attemptIdOf(context, n));

const HANDLERS = {
  run: saveDocument,
  phase: savePhase,
  stream: (context, { n, role }) => openStep(context, n, role, role),
  session: saveSession,
  check: saveCheck,
  rejected: saveRejection,
  saved: saveWorkRef,
};

function saveEvent(runId, doc, event) {
  if (!Object.hasOwn(HANDLERS, event.type)) return;
  const db = database();
  transaction(db, () => HANDLERS[event.type]({ db, runId, doc, projectId: projectOf(db, runId) }, event));
}

/** The end of one document. In a roadmap, the run goes on. */
function endDocument(runId, doc, status, message) {
  const db = database();
  transaction(db, () => {
    const projectId = projectOf(db, runId);
    closeAttempts(db, runId, message);
    if (status === 'success') setFeature(db, projectId, doc, 'done');
    else setFeature(db, projectId, doc, 'failed', message);
  });
  if (process.env.RALPH_IN_ROADMAP !== '1') endRun(runId, status, message);
}

/**
 * Only this project: the others may be writing at the same time. The second hash
 * is of what `tvk notify` and `tvk doctor` write, which may happen during a run.
 */
function fingerprint(runId) {
  const db = database();
  const projectId = projectOf(db, runId);
  const ofProject = 'WHERE project_id = ?';
  const ofFeatures = `WHERE feature_id IN (SELECT id FROM features ${ofProject})`;
  const ofPhases = `WHERE phase_id IN (SELECT id FROM phases ${ofFeatures})`;
  const history = {
    runs: ofProject,
    features: ofProject,
    phases: ofFeatures,
    tasks: ofPhases,
    attempts: ofPhases,
    steps: `WHERE attempt_id IN (SELECT id FROM attempts ${ofPhases})`,
  };
  const settings = { projects: 'WHERE id = ?', recipients: ofProject };
  const hashOf = (filters) => {
    const hash = createHash('sha256');
    for (const [table, filter] of Object.entries(filters))
      hash.update(JSON.stringify(db.prepare(`SELECT * FROM ${table} ${filter} ORDER BY id`).all(projectId)));
    return hash.digest('hex');
  };
  return `${hashOf(history)} ${hashOf(settings)}`;
}

function main([command, ...args]) {
  const runId = Number(process.env.TORVIK_RUN_ID);
  if (command === 'start') console.log(claimRun(process.cwd(), args[1], Number(args[0])));
  else if (command === 'event') saveEvent(runId, args[0], JSON.parse(readFileSync(0, 'utf8')));
  else if (command === 'end') endDocument(runId, ...args);
  else if (command === 'fingerprint') console.log(fingerprint(runId));
  else throw new Error('uso: history.mjs <start|event|end|fingerprint>');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  // Stopping the loop signals the whole group: finish what is being written.
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => {});
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`[banco] ${error.message}`);
    process.exitCode = 1;
  }
}
