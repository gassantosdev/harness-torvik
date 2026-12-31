// The events of a run: built from the database, kept there until they are
// delivered, and sent to the webhook. A failure here never stops a run.
//
// Called by loop.sh, from the root of the project:
//   notifications.mjs <type> [message] [document]
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { database, transaction } from './database.mjs';
import { isRoadmap, titleOf } from './document.mjs';
import { clean, compose, lateNotice, MAX_TEXT, shortReason } from './messages.mjs';
import { capitalize } from './names.mjs';
import { listRecipients } from './recipients.mjs';
import { hasDestination, isDisabled, send, TIMEOUT_MS } from './webhook.mjs';
import { reasonOf } from './webhook-response.mjs';
import { tryGit } from './workpoint.mjs';

/** Of the format. The workflow refuses the ones it does not know. */
export const EVENT_VERSION = 1;
const IMPORTANT = ['harness.configured', 'answer.waiting', 'run.completed', 'run.failed'];
export const EVENT_TYPES = ['phase.completed', 'feature.completed', 'quota.waiting', ...IMPORTANT, 'test'];
/** Longer than the wait, or another process would send the same event. */
const CLAIM_MS = 2 * TIMEOUT_MS;
const LATE_MS = 10 * 60_000;
const DAY_MS = 86_400_000;
/** Old news help nobody; what was delivered only serves to find a problem. */
const KEPT = { pendingMs: 3 * DAY_MS, deliveredMs: 30 * DAY_MS };
/** The words of loop.sh when every attempt was rejected. */
const NO_ATTEMPT_LEFT = /^a fase \d+ falhou \d+ vez/;

/** Where the run is: its last attempt, or the feature of `doc`. */
function readContext(db, runId, doc) {
  const run = db
    .prepare(
      `SELECT runs.project_id AS projectId, runs.max_attempts AS maxAttempts, runs.started_at AS startedAt, runs.document, projects.name, projects.root
       FROM runs JOIN projects ON projects.id = runs.project_id WHERE runs.id = ?`,
    )
    .get(runId);
  const last = db
    .prepare(
      `SELECT attempts.number AS attempt, attempts.status, attempts.reason, phases.id, phases.number, phases.title, features.id AS featureId
       FROM attempts JOIN phases ON phases.id = attempts.phase_id JOIN features ON features.id = phases.feature_id
       WHERE attempts.run_id = :run AND (:doc IS NULL OR features.doc = :doc) ORDER BY attempts.id DESC LIMIT 1`,
    )
    .get({ run: runId, doc });
  const feature = db
    .prepare(
      `SELECT id, doc, position AS number,
         (SELECT count(*) FROM features AS others WHERE others.project_id = features.project_id AND position IS NOT NULL) AS total,
         (SELECT count(*) FROM phases WHERE feature_id = features.id AND status <> 'removed') AS phases,
         (SELECT count(*) FROM phases WHERE feature_id = features.id AND status = 'done') AS donePhases
       FROM features WHERE project_id = :project AND (doc = :doc OR (:doc IS NULL AND id = :last))`,
    )
    .get({ project: run.projectId, doc, last: last?.featureId ?? null });
  return { run, last, feature };
}

/** Of one run, or of a phase or feature in every run: a resumed one shows its whole cost. */
const readSpent = (db, column, id) =>
  db
    .prepare(
      `SELECT coalesce(sum(coalesce(attempts.ended_at, :now) - attempts.started_at), 0) AS durationMs,
         coalesce(sum((SELECT sum(cost_usd) FROM steps WHERE attempt_id = attempts.id)), 0) AS costUsd
       FROM attempts JOIN phases ON phases.id = attempts.phase_id WHERE ${column} = :id`,
    )
    .get({ now: Date.now(), id });

/** Written by loop.sh in the branch that is in the folder. Without it, the notification goes on. */
const pullRequestLink = () => tryGit('config', '--get', `branch.${tryGit('branch', '--show-current')}.ralphPr`);

/** Which phase stopped the run, if it was in one, and why. */
function readFailure(last, message) {
  const isRejected = last?.status === 'rejected' && (!message || NO_ATTEMPT_LEFT.test(message));
  if (isRejected) return { isInPhase: true, reason: shortReason(last.reason) };
  return { isInPhase: last?.status === 'stopped' && last.reason === message, reason: message };
}

/** What the template says of a run that stopped. `note` names the features, when more than one failed. */
function describeStop({ last, feature }, { message, note }) {
  const { isInPhase, reason } = readFailure(last, message);
  // After its phases, as in the pull request, the feature is still where it stopped.
  const hasPlace = isInPhase || last?.status === 'approved';
  const full = note ?? (feature ? `${feature.name}: ${message}` : message);
  const only = hasPlace ? reason : full;
  return { isInPhase, hasPlace, message: full, reason: note ? `${note} Na última: ${reason}` : only };
}

const describeFeature = ({ run, feature }, doc) => {
  if (!feature && !doc) return null;
  // Run on its own, it may still have the place of an earlier roadmap.
  const number = isRoadmap(path.join(run.root, run.document)) ? (feature?.number ?? null) : null;
  return { name: clean(titleOf(feature?.doc ?? doc, run.root)), number, total: number && feature.total };
};

function spentOn(db, runId, { type, context: { run, last, feature } }) {
  if (type.startsWith('run.')) return { ...readSpent(db, 'attempts.run_id', runId), durationMs: Date.now() - run.startedAt };
  if (type === 'phase.completed' && last) return readSpent(db, 'phases.id', last.id);
  return readSpent(db, 'phases.feature_id', feature?.id ?? null);
}

/**
 * Options: `doc` is the feature, or the last one that ran; `message` is the reason, or the title of the end;
 * `until` and `kind` are of the waits; `delivered` is { done, total }, of a roadmap.
 */
function buildEvent(db, runId, type, { doc = null, message = '', note = null, until = null, kind = null, delivered = null }) {
  const context = readContext(db, runId, doc);
  const { run, last } = context;
  const isEnd = type.startsWith('run.');
  const feature = isEnd && !doc ? null : describeFeature(context, doc);
  let failure = null;
  if (type === 'run.failed') failure = describeStop({ last: doc && last, feature }, { message, note });
  else if (kind === 'failure') failure = { ...readFailure(last, message), hasPlace: true };
  const hasPhase = last && (failure ? failure.isInPhase : !type.endsWith('.completed') || type === 'phase.completed');
  const { costUsd, durationMs } = spentOn(db, runId, { type, context });
  const event = {
    version: EVENT_VERSION,
    id: randomUUID(),
    type,
    createdAt: new Date().toISOString(),
    project: run.name,
    // The name that the first workflow reads.
    source: run.name,
    feature: failure && !failure.hasPlace ? null : feature,
    phase: hasPhase ? { number: last.number, total: context.feature.phases, title: capitalize(clean(last.title)) } : null,
    attempt: hasPhase ? { number: last.attempt, max: run.maxAttempts } : null,
    costUsd: Math.round(costUsd * 100) / 100,
    durationMs,
  };
  const text = compose(type, {
    ...{ ...event, until, kind, delivered, message },
    ...failure,
    phases: context.feature && { done: context.feature.donePhases, total: context.feature.phases },
    document: isRoadmap(path.join(run.root, run.document)) ? null : run.document,
    link: doc && type.endsWith('.completed') ? pullRequestLink() : null,
  });
  return { ...event, until: until === null ? null : new Date(until).toISOString(), delay: null, ...text };
}

const isText = (value) => typeof value === 'string' && value !== '' && value.length <= MAX_TEXT;
const isTextOrNull = (value) => value === null || isText(value);
/** These fields, and no other. */
const hasFields = (value, fields) =>
  Object.keys(value ?? {}).every((name) => Object.hasOwn(fields, name)) &&
  Object.entries(fields).every(([name, isValid]) => value?.[name] !== undefined && isValid(value[name]));
const STATUS = { symbol: isText, text: isText };
const LINE = { symbol: isTextOrNull, label: isTextOrNull, value: isText };

const SHAPE = {
  version: (value) => value === EVENT_VERSION,
  id: (value) => /^[0-9a-f-]{36}$/.test(value),
  type: (value) => EVENT_TYPES.includes(value),
  createdAt: (value) => !Number.isNaN(Date.parse(value)),
  project: (value) => typeof value === 'string' && value !== '',
  source: (value) => typeof value === 'string',
  feature: (value) => value === null || typeof value.name === 'string',
  phase: (value) => value === null || Number.isInteger(value.number),
  attempt: (value) => value === null || Number.isInteger(value.number),
  costUsd: (value) => value === null || value >= 0,
  durationMs: (value) => value === null || value >= 0,
  until: (value) => value === null || !Number.isNaN(Date.parse(value)),
  delay: isTextOrNull,
  title: isText,
  details: (value) => typeof value === 'string' && value.length <= MAX_TEXT,
  status: (value) => hasFields(value, STATUS),
  lines: (value) => Array.isArray(value) && value.every((line) => hasFields(line, LINE)),
  action: isTextOrNull,
  recipients: (value) => Array.isArray(value) && value.every(({ platform, to }) => platform && to),
};

/** What does not follow the format: fields missing, unknown or wrong. */
export const findEventErrors = (event) => [
  ...Object.keys(event).filter((name) => !Object.hasOwn(SHAPE, name)),
  ...Object.keys(SHAPE).filter((name) => event[name] === undefined || !SHAPE[name](event[name])),
];

const wants = ({ scope }, type) => scope === 'all' || IMPORTANT.includes(type);
const toPayload = ({ platform, address }) => ({ platform, to: address });

function claim(db, id) {
  const now = Date.now();
  return transaction(db, () =>
    db
      .prepare('UPDATE events SET claimed_until = ? WHERE id = ? AND delivered_at IS NULL AND claimed_until < ?')
      .run(now + CLAIM_MS, id, now),
  ).changes === 1;
}

/** Delivered only when nobody is missing. `recipients` and `causes` are in the same order. */
function settle(db, id, recipients, { failure, causes }) {
  const error = failure ?? causes.find(Boolean) ?? null;
  const now = Date.now();
  transaction(db, () => {
    // Either of them may have been removed during the wait.
    const save = db.prepare(
      `INSERT INTO deliveries (event_id, recipient_id, delivered_at, error)
       SELECT events.id, recipients.id, ?, ? FROM events, recipients WHERE events.id = ? AND recipients.id = ?
       ON CONFLICT (event_id, recipient_id) DO UPDATE SET delivered_at = excluded.delivered_at, error = excluded.error`,
    );
    recipients.forEach((recipient, index) => save.run(causes[index] ? null : now, causes[index], id, recipient.id));
    db.prepare('UPDATE events SET claimed_until = 0, delivered_at = ?, error = ? WHERE id = ?').run(error ? null : now, error, id);
  });
  return error;
}

const readAccepted = (db, id) =>
  new Set(db.prepare('SELECT recipient_id AS id FROM deliveries WHERE event_id = ? AND delivered_at IS NOT NULL').all(id).map((row) => row.id));

const readPending = (db, projectId) =>
  db.prepare('SELECT id, type, body, created_at AS createdAt FROM events WHERE project_id = ? AND delivered_at IS NULL ORDER BY created_at').all(projectId);

const NOTHING_TO_SEND = { failure: null, causes: [] };
const OFFLINE = ['no-response', 'command-failed'];

function markLate(event, createdAt) {
  if (Date.now() - createdAt < LATE_MS) return event;
  const delay = lateNotice(createdAt);
  return { ...event, delay, details: clean(`${delay}\n${event.details}`) };
}

/** Sends what is waiting, oldest first. Returns the cause of the last problem, or null. */
export async function deliverPending(root, projectId) {
  if (isDisabled() || !hasDestination()) return null;
  const db = database();
  const recipients = listRecipients(root);
  let problem = null;
  for (const { id, type, body, createdAt } of readPending(db, projectId)) {
    if (!claim(db, id)) continue;
    const accepted = readAccepted(db, id);
    const missing = recipients.filter((recipient) => wants(recipient, type) && !accepted.has(recipient.id));
    // Without anybody registered, the workflow may still have its own list.
    const isWanted = recipients.length === 0 || missing.length > 0;
    const result = isWanted ? await send(root, { ...markLate(JSON.parse(body), createdAt), recipients: missing.map(toPayload) }) : NOTHING_TO_SEND;
    problem = settle(db, id, missing, result) ?? problem;
    // The others would wait for the same silence.
    if (OFFLINE.includes(result.failure)) break;
  }
  return problem;
}

/** Inside a transaction: who calls may have more to write with it. */
export function keep(db, runId, projectId, event) {
  const errors = findEventErrors({ ...event, recipients: [] });
  if (errors.length > 0) throw new Error(`evento inválido: ${errors.join(', ')}`);
  const now = Date.now();
  db.prepare('DELETE FROM events WHERE created_at < ? OR (delivered_at IS NULL AND created_at < ?)').run(
    now - KEPT.deliveredMs,
    now - KEPT.pendingMs,
  );
  db.prepare('INSERT INTO events (id, project_id, run_id, type, body, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
    event.id,
    projectId,
    runId,
    event.type,
    JSON.stringify(event),
    now,
  );
}

/** Never throws: the phase that is going well does not depend on this. */
export async function notify(runId, type, options = {}) {
  if (isDisabled() || !runId) return;
  try {
    const db = database();
    const { run } = readContext(db, runId, null);
    // Without an address, it waits for one only if there is someone to receive it.
    if (!hasDestination() && listRecipients(run.root).length === 0) return;
    const event = buildEvent(db, runId, type, options);
    transaction(db, () => keep(db, runId, run.projectId, event));
    const problem = await deliverPending(run.root, run.projectId);
    if (problem) console.log(`[ralph] aviso: notificação não entregue: ${reasonOf(problem)}. Vou tentar de novo no próximo aviso.`);
  } catch (error) {
    console.log(`[ralph] aviso: a notificação falhou: ${error.message}`);
  }
}

export const eventOutsideRun = (type, project, facts = {}) => ({
  ...{ version: EVENT_VERSION, id: randomUUID(), type, createdAt: new Date().toISOString() },
  ...{ project, source: project, feature: null, phase: null, attempt: null, costUsd: null, durationMs: null, until: null, delay: null },
  ...compose(type, facts),
});

/** Not kept: the user is looking. Returns what `send` does. */
export const sendTest = (root, project, recipients) =>
  send(root, { ...eventOutsideRun('test', project), recipients: recipients.map(toPayload) });

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [type, message, doc] = process.argv.slice(2);
  await notify(Number(process.env.TORVIK_RUN_ID), type, { message, doc: doc || null });
}
