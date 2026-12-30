// Questions of a run in the background. The panel answers through the database.
import { setTimeout as sleep } from 'node:timers/promises';

import { database, transaction } from './database.mjs';
import { projectOf } from './history.mjs';

const POLL_MS = 300;

function open(runId, { doc, kind, notice, countdownMs }) {
  const db = database();
  return transaction(db, () => {
    const feature = db
      .prepare('SELECT id FROM features WHERE project_id = ? AND doc = ?')
      .get(projectOf(db, runId), doc);
    const now = Date.now();
    return db
      .prepare('INSERT INTO questions (run_id, feature_id, kind, notice, deadline, asked_at) VALUES (?, ?, ?, ?, ?, ?) RETURNING id')
      .get(runId, feature.id, kind, notice ?? null, now + countdownMs, now).id;
  });
}

/** The question that a run is waiting on, or undefined. */
export const openQuestion = (runId) =>
  database()
    .prepare(
      `SELECT questions.id, questions.kind, questions.notice, questions.deadline, features.name, features.doc
       FROM questions JOIN features ON features.id = questions.feature_id
       WHERE questions.run_id = ? AND questions.answered_at IS NULL ORDER BY questions.id DESC LIMIT 1`,
    )
    .get(runId);

export function cancelCountdown(id) {
  const db = database();
  transaction(db, () => db.prepare('UPDATE questions SET deadline = NULL WHERE id = ? AND answered_at IS NULL').run(id));
}

/** The first answer wins: two panels may be open. */
export function answerQuestion(id, answer, guidance = null) {
  const db = database();
  transaction(db, () =>
    db
      .prepare('UPDATE questions SET answer = ?, guidance = ?, answered_at = ? WHERE id = ? AND answered_at IS NULL')
      .run(answer, guidance, Date.now(), id),
  );
}

/**
 * Waits for the answer, the end of the countdown, or `isSettled`, for when the
 * question loses its reason. Returns { answer, guidance }; "none" without one.
 */
export async function ask(runId, question, { isSettled = () => false, isInterrupted }) {
  const id = open(runId, question);
  const read = database().prepare('SELECT answer, guidance, deadline FROM questions WHERE id = ?');
  for (;;) {
    const { answer, guidance, deadline } = read.get(id);
    if (answer) return { answer, guidance };
    if (isInterrupted()) answerQuestion(id, 'exit');
    else if (isSettled()) answerQuestion(id, 'continue');
    else if (deadline !== null && Date.now() >= deadline) answerQuestion(id, 'none');
    else await sleep(POLL_MS);
  }
}
