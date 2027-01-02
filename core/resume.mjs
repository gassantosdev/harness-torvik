// Goes on from where a phase stopped.
//
// Called by loop.sh, from the root of the project:
//   resume.mjs save <document> <phase>                 prints the commit with the work
//   resume.mjs collect <document> <phase>              puts away what a stopped run left
//   resume.mjs restore <document> <phase> <spec hash>  brings it back; prints how to go on
//   resume.mjs unconfirmed <document> <phase>          tasks that wait for confirmation
//   resume.mjs forget <document> <phase>               after the phase is committed
//   resume.mjs discard <document> <phase>              starting over: prints where the old work stays
//   resume.mjs used <document> <phase>                 attempts already made in this run
//   resume.mjs tree                                    changes if any file changes
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { AGENT_DIRS } from './agent-files.mjs';
import { CONFIG_FILE, loadConfig } from './config.mjs';
import { database, transaction } from './database.mjs';
import { slugOf } from './document.mjs';
import { projectOf } from './history.mjs';
import { changedFiles, clean, currentTree, git, isDirty, parentOf, restoreWork, saveWork, treeOf, tryGit } from './workpoint.mjs';

const DIRTY = 'há mudanças não commitadas. Commite, guarde ou descarte antes.';
/** The code was already checked: if it changes, it has to be checked again. */
const isChecked = (step) => step === 'review' || step === 'final';
const refOf = (doc, phase) => `refs/torvik/${slugOf(doc)}/${phase}`;

const ATTEMPTS = `SELECT attempts.* FROM attempts
  JOIN phases ON phases.id = attempts.phase_id JOIN features ON features.id = phases.feature_id
  WHERE features.project_id = ? AND features.doc = ? AND phases.number = ?`;

function lastAttempt(runId, doc, phase, filter = '') {
  const db = database();
  return db.prepare(`${ATTEMPTS} ${filter} ORDER BY attempts.id DESC LIMIT 1`).get(projectOf(db, runId), doc, phase);
}

/** The last attempt, when its work can go on. */
function findUnfinished(runId, doc, phase) {
  const attempt = lastAttempt(runId, doc, phase);
  if (!attempt?.work_ref || !attempt.resume_step || attempt.status === 'approved') return null;
  return tryGit('cat-file', '-e', `${attempt.work_ref}^{commit}`) === null ? null : attempt;
}

/** What the agent can't change either: it would enter the commit of the phase. */
function refuseProtected(files) {
  const { protect } = loadConfig();
  const entries = [CONFIG_FILE, ...AGENT_DIRS, ...protect.paths].map((entry) => entry.replace(/\/$/, ''));
  const refused = files.filter((file) => entries.some((entry) => file === entry || file.startsWith(`${entry}/`)));
  if (refused.length > 0)
    throw new Error(`${refused.join(', ')} mudou depois que a fase parou. Commite ou desfaça essa mudança antes de retomar.`);
}

/** Saves the files left in the folder as the work of the phase, and cleans it. */
export function collect(runId, doc, phase) {
  if (!isDirty()) return;
  const attempt = findUnfinished(runId, doc, phase);
  // On top of other commits, there is no way to tell whose changes these are.
  if (!attempt || parentOf(attempt.work_ref) !== git(['rev-parse', 'HEAD'])) throw new Error(DIRTY);
  const changed = changedFiles(attempt.work_ref, currentTree());
  refuseProtected(changed);
  const commit = saveWork(refOf(doc, phase));
  // Files changed by hand need the checks again before the review.
  const step = changed.length > 0 && isChecked(attempt.resume_step) ? 'checks' : attempt.resume_step;
  const db = database();
  transaction(db, () =>
    db.prepare('UPDATE attempts SET work_ref = ?, resume_step = ? WHERE id = ?').run(commit, step, attempt.id),
  );
  clean(commit);
}

/** The full text is in the project; without it, the summary of the database. */
function rejectionText(attempt) {
  if (!attempt) return '';
  const text = attempt.report && existsSync(attempt.report) ? readFileSync(attempt.report, 'utf8') : '';
  if (!attempt.report?.endsWith('.json')) return text || attempt.reason;
  try {
    return JSON.parse(text).result || attempt.reason;
  } catch {
    return attempt.reason;
  }
}

const providerOf = ({ id }) =>
  database().prepare('SELECT provider FROM steps WHERE attempt_id = ? AND provider IS NOT NULL ORDER BY id DESC LIMIT 1').get(id)?.provider;

function restore(runId, doc, phase, specHash) {
  const attempt = findUnfinished(runId, doc, phase);
  if (!attempt) return {};
  if (!restoreWork(attempt.work_ref)) {
    // Under another name: the phase starting over saves its own work.
    const ref = `${refOf(doc, phase)}-conflito-${Date.now()}`;
    git(['update-ref', ref, attempt.work_ref]);
    return { notice: `o código incompleto da fase ${phase} conflita com commits novos. A fase recomeça; ele continua em ${ref}.` };
  }
  const isRejected = attempt.status === 'rejected';
  const isSpecChanged = attempt.spec_hash !== specHash;
  const isSameCode = currentTree() === treeOf(attempt.work_ref);
  let step = isRejected || isSpecChanged ? 'implement' : attempt.resume_step;
  if (isChecked(step) && !isSameCode) step = 'checks';
  return {
    step,
    attempt: isRejected ? attempt.number + 1 : attempt.number,
    feedback: step === 'implement' ? rejectionText(lastAttempt(runId, doc, phase, "AND attempts.status = 'rejected'")) : '',
    isSpecChanged,
    provider: providerOf(attempt),
  };
}

/** Starting over saves new work on the same reference: the old one gets another. */
function discard(doc, phase) {
  const work = tryGit('rev-parse', '-q', '--verify', refOf(doc, phase));
  if (!work) return;
  const ref = `${refOf(doc, phase)}-descartado-${Date.now()}`;
  git(['update-ref', ref, work]);
  console.log(ref);
}

const usedAttempts = (runId, doc, phase) => lastAttempt(runId, doc, phase, `AND attempts.run_id = ${runId}`)?.number ?? 0;

/** New migrations in the unfinished work: starting over does not undo them in the database. */
export function unfinishedMigrations(runId, doc, phase) {
  const attempt = findUnfinished(runId, doc, phase);
  if (!attempt) return [];
  return changedFiles(parentOf(attempt.work_ref), attempt.work_ref).filter((file) => /(^|\/)migrations\/.*\.sql$/.test(file));
}

function listUnconfirmed(runId, doc, phase) {
  const db = database();
  return db
    .prepare(
      `SELECT tasks.code, tasks.title FROM tasks
       JOIN phases ON phases.id = tasks.phase_id JOIN features ON features.id = phases.feature_id
       WHERE features.project_id = ? AND features.doc = ? AND phases.number = ? AND tasks.status = 'unconfirmed'
       ORDER BY tasks.id`,
    )
    .all(projectOf(db, runId), doc, phase)
    .map(({ code, title }) => `- ${code} ${title}`);
}

function main([command, doc, phaseText, specHash]) {
  const runId = Number(process.env.TORVIK_RUN_ID);
  const phase = Number(phaseText);
  if (command === 'save') console.log(saveWork(refOf(doc, phase)));
  else if (command === 'collect') collect(runId, doc, phase);
  else if (command === 'restore') console.log(JSON.stringify(restore(runId, doc, phase, specHash)));
  else if (command === 'unconfirmed') console.log(listUnconfirmed(runId, doc, phase).join('\n'));
  else if (command === 'forget') tryGit('update-ref', '-d', refOf(doc, phase));
  else if (command === 'discard') discard(doc, phase);
  else if (command === 'used') console.log(usedAttempts(runId, doc, phase));
  else if (command === 'tree') console.log(currentTree());
  else throw new Error('uso: resume.mjs <save|collect|restore|unconfirmed|forget|discard|used|tree>');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // Stopping the loop signals the whole group: finish what is being saved.
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => {});
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
