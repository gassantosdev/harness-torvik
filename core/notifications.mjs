// The events of a run: built from the database, kept there until they are
// delivered, and sent to the webhook. A failure here never stops a run.
//
// Called by loop.sh, from the root of the project:
//   notifications.mjs <type> [message]
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { money } from './costs.mjs';
import { database, transaction } from './database.mjs';
import { listRecipients } from './recipients.mjs';
import { hasDestination, isDisabled, send } from './webhook.mjs';

/** Of the format. The workflow refuses the ones it does not know. */
export const EVENT_VERSION = 1;
const IMPORTANT = ['answer.waiting', 'run.completed', 'run.failed'];
export const EVENT_TYPES = ['phase.completed', 'feature.completed', 'quota.waiting', ...IMPORTANT, 'test'];
const MAX_TEXT = 400;
const CLAIM_MS = 15_000;
const LATE_MS = 10 * 60_000;
const DAY_MS = 86_400_000;
/** Old news help nobody; what was delivered only serves to find a problem. */
const KEPT = { pendingMs: 3 * DAY_MS, deliveredMs: 30 * DAY_MS };
const SECRET =
  /(sk-[\w-]{16,}|gh[pousr]_\w{20,}|AKIA[0-9A-Z]{16}|eyJ[\w-]{10,}\.[\w.-]+|\b\w+:\/\/[^\s:@/]+:[^\s@]+@\S+|\b\w*(?:key|token|secret|password|senha)\w*\s*[=:]\s*\S+)/gi;

const clean = (text) => {
  const short = String(text ?? '').replace(SECRET, '[oculto]').replace(/[ \t]+/g, ' ').trim();
  return short.length > MAX_TEXT ? `${short.slice(0, MAX_TEXT - 1)}…` : short;
};

const minutes = (ms) => {
  const total = Math.round(ms / 60_000);
  if (total < 1) return 'menos de 1 min';
  return total < 60 ? `${total} min` : `${Math.floor(total / 60)} h ${total % 60} min`;
};
const spent = ({ costUsd, durationMs }) => `${money(costUsd)} · ${minutes(durationMs)}`;
const at = (ms) => new Date(ms).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });

/** Title and details of each type. */
const TEXTS = {
  'phase.completed': ({ feature, phase }, event) => [
    `${feature.name}: fase ${phase.number} de ${phase.total} entregue`,
    `${phase.title}\n${spent(event)}`,
  ],
  'feature.completed': ({ feature }, event) => [
    `${feature.name} entregue${feature.number ? ` (${feature.number} de ${feature.total})` : ''}`,
    spent(event),
  ],
  'quota.waiting': ({ feature }, { until }) => [
    `Sem cota até ${at(until)}`,
    `${feature ? `${feature.name} continua` : 'A execução continua'} sozinha depois disso.`,
  ],
  'answer.waiting': ({ feature }, { until, kind, message }) => [
    kind === 'approval' ? `${feature.name} espera a sua aprovação` : `${feature.name} falhou: o que fazer?`,
    [message, `Responda em \`vik watch\`. Sem resposta, segue adiante às ${at(until)}.`].filter(Boolean).join('\n'),
  ],
  'run.completed': (_, event) => [event.message, spent(event)],
  'run.failed': (_, event) => ['A execução parou', `${event.message}\n${spent(event)}`],
};

/** Where the run is: its last attempt, or the feature of `doc`. */
function readContext(db, runId, doc) {
  const run = db
    .prepare(
      `SELECT runs.project_id AS projectId, runs.max_attempts AS maxAttempts, runs.started_at AS startedAt, projects.name, projects.root
       FROM runs JOIN projects ON projects.id = runs.project_id WHERE runs.id = ?`,
    )
    .get(runId);
  const last = db
    .prepare(
      `SELECT attempts.number AS attempt, phases.id, phases.number, phases.title, features.id AS featureId
       FROM attempts JOIN phases ON phases.id = attempts.phase_id JOIN features ON features.id = phases.feature_id
       WHERE attempts.run_id = :run AND (:doc IS NULL OR features.doc = :doc) ORDER BY attempts.id DESC LIMIT 1`,
    )
    .get({ run: runId, doc });
  const feature = db
    .prepare(
      `SELECT id, name, position AS number,
         (SELECT count(*) FROM features AS others WHERE others.project_id = features.project_id AND position IS NOT NULL) AS total,
         (SELECT count(*) FROM phases WHERE feature_id = features.id AND status <> 'removed') AS phases
       FROM features WHERE project_id = :project AND (doc = :doc OR (:doc IS NULL AND id = :last))`,
    )
    .get({ project: run.projectId, doc, last: last?.featureId ?? null });
  return { run, last, feature };
}

/** In this run, for one phase, one feature or everything. */
const readSpent = (db, runId, filter, id) =>
  db
    .prepare(
      `SELECT coalesce(sum(coalesce(attempts.ended_at, :now) - attempts.started_at), 0) AS durationMs,
         coalesce(sum((SELECT sum(cost_usd) FROM steps WHERE attempt_id = attempts.id)), 0) AS costUsd
       FROM attempts JOIN phases ON phases.id = attempts.phase_id WHERE attempts.run_id = :run AND ${filter} = :id`,
    )
    .get({ now: Date.now(), run: runId, id });

function buildEvent(db, runId, type, { doc = null, message = '', until = null, kind = null }) {
  const { run, last, feature } = readContext(db, runId, doc);
  const isWhole = type.startsWith('run.');
  const hasPhase = !isWhole && type !== 'feature.completed' && last;
  const { costUsd, durationMs } = isWhole
    ? { ...readSpent(db, runId, 'attempts.run_id', runId), durationMs: Date.now() - run.startedAt }
    : hasPhase && type === 'phase.completed'
      ? readSpent(db, runId, 'phases.id', last.id)
      : readSpent(db, runId, 'phases.feature_id', feature?.id ?? null);
  const event = {
    version: EVENT_VERSION,
    id: randomUUID(),
    type,
    createdAt: new Date().toISOString(),
    project: run.name,
    // The name that the first workflow reads.
    source: run.name,
    feature: !isWhole && feature ? { name: feature.name, number: feature.number, total: feature.number ? feature.total : null } : null,
    phase: hasPhase ? { number: last.number, total: feature.phases, title: clean(last.title) } : null,
    attempt: hasPhase ? { number: last.attempt, max: run.maxAttempts } : null,
    costUsd: Math.round(costUsd * 100) / 100,
    durationMs,
    until: until === null ? null : new Date(until).toISOString(),
  };
  const [title, details] = TEXTS[type](event, { costUsd, durationMs, until, kind, message });
  return { ...event, title: clean(title), details: clean(details) };
}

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
  title: (value) => typeof value === 'string' && value !== '' && value.length <= MAX_TEXT,
  details: (value) => typeof value === 'string' && value.length <= MAX_TEXT,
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

const settle = (db, id, error) =>
  transaction(db, () =>
    db.prepare('UPDATE events SET claimed_until = 0, delivered_at = ?, error = ? WHERE id = ?').run(error ? null : Date.now(), error, id),
  );

const readPending = (db, projectId) =>
  db.prepare('SELECT id, type, body, created_at AS createdAt FROM events WHERE project_id = ? AND delivered_at IS NULL ORDER BY created_at').all(projectId);

function markLate(event, createdAt) {
  if (Date.now() - createdAt < LATE_MS) return event;
  const when = new Date(createdAt).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  return { ...event, details: clean(`Aviso atrasado, de ${when}.\n${event.details}`) };
}

/** Sends what is waiting, oldest first. Returns the last problem, or null. */
export async function deliverPending(root, projectId) {
  if (isDisabled() || !hasDestination(root)) return null;
  const db = database();
  const recipients = listRecipients(root);
  let problem = null;
  for (const { id, type, body, createdAt } of readPending(db, projectId)) {
    if (!claim(db, id)) continue;
    const chosen = recipients.filter((recipient) => wants(recipient, type));
    // Without anybody registered, the workflow may still have its own list.
    const isWanted = recipients.length === 0 || chosen.length > 0;
    const failure = isWanted ? await send(root, { ...markLate(JSON.parse(body), createdAt), recipients: chosen.map(toPayload) }) : null;
    settle(db, id, failure?.message ?? null);
    problem = failure?.message ?? problem;
    // The others would wait for the same silence.
    if (failure?.isOffline) break;
  }
  return problem;
}

function keep(db, runId, projectId, event) {
  const now = Date.now();
  transaction(db, () => {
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
  });
}

/** Never throws: the phase that is going well does not depend on this. */
export async function notify(runId, type, options = {}) {
  if (isDisabled() || !runId) return;
  try {
    const db = database();
    const { run } = readContext(db, runId, null);
    // With no address there will be no one to send it to later.
    if (!hasDestination(run.root)) return;
    const event = buildEvent(db, runId, type, options);
    const errors = findEventErrors({ ...event, recipients: [] });
    if (errors.length > 0) throw new Error(`evento inválido: ${errors.join(', ')}`);
    keep(db, runId, run.projectId, event);
    const problem = await deliverPending(run.root, run.projectId);
    if (problem) console.log(`[ralph] aviso: notificação não entregue: ${problem}. Vou tentar de novo no próximo aviso.`);
  } catch (error) {
    console.log(`[ralph] aviso: a notificação falhou: ${error.message}`);
  }
}

/** Only to one recipient, and not kept: the user is looking. Null when it was accepted. */
export async function sendTest(root, project, recipient) {
  const event = {
    ...{ version: EVENT_VERSION, id: randomUUID(), type: 'test', createdAt: new Date().toISOString() },
    ...{ project, source: project, feature: null, phase: null, attempt: null, costUsd: null, durationMs: null, until: null },
    ...{ title: 'Mensagem de teste', details: 'Os avisos do Torvik vão chegar aqui.', recipients: [toPayload(recipient)] },
  };
  return (await send(root, event))?.message ?? null;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [type, message] = process.argv.slice(2);
  await notify(Number(process.env.TORVIK_RUN_ID), type, { message });
}
