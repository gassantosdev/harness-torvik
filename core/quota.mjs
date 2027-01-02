// The lack of quota is a wait, not a failure.
//
// Called by loop.sh, from the root of the project:
//   quota.mjs after <stream> <model>    keeps the usage; prints "quota" if the session ended for lack of it
//   quota.mjs before                    near the limit and near the renewal, waits for it
//   quota.mjs recover <stream> <model>  returns when there is quota again; fails if it is not worth waiting
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import { markBack } from './agent-choice.mjs';
import { loadConfig, toMs } from './config.mjs';
import { dateOf, timeOf } from './messages.mjs';
import { notify } from './notifications.mjs';
import { providerOf } from './providers/index.mjs';
import { setWaiting } from './runs.mjs';

const USAGE_FILE = '.ralph/limits.json';
const TRIES = 5;
const NEAR_RENEWAL_MS = 30 * 60_000;
const POLL_MS = 1000;
// The clock of the server may be a little behind. The tests shorten it.
const RETRY_MS = Number(process.env.RALPH_QUOTA_RETRY ?? 60) * 1000;

/** By the clock: a suspended computer does not make the wait longer. */
async function waitUntil(target) {
  const runId = Number(process.env.TORVIK_RUN_ID);
  setWaiting(runId, target);
  while (Date.now() < target) await sleep(Math.min(POLL_MS, Math.max(1, target - Date.now())));
  setWaiting(runId, null);
}

const weeklyError = ({ until }) =>
  new Error(`limite semanal atingido.${until ? ` A cota volta em ${dateOf(until)}.` : ''} Está tudo salvo: rode de novo depois disso.`);

async function recover(stream, model) {
  await waitForQuota(stream, model);
  markBack(providerOf().id);
}

async function waitForQuota(stream, model) {
  const { readSession, probe } = providerOf();
  const { maxWait } = loadConfig().onQuota;
  const limit = Date.now() + toMs(maxWait);
  let last = readSession(readFileSync(stream, 'utf8'), model);
  let answer = probe(model);
  if (answer.hasAnswer) return console.log('A cota já está disponível.');

  for (let attempt = 1; attempt <= TRIES; attempt += 1) {
    if (answer.isQuota) last = { ...answer, until: answer.until ?? last.until };
    if (last.isWeekly) throw weeklyError(last);
    if (last.until > limit)
      throw new Error(`a cota só volta em ${dateOf(last.until)}, além da espera máxima de ${maxWait} (onQuota.maxWait). Está tudo salvo.`);
    const target = Math.max(last.until ?? 0, Date.now()) + RETRY_MS;
    console.log(`Sem cota. Nova tentativa às ${timeOf(target)}.`);
    if (attempt === 1) await notify(Number(process.env.TORVIK_RUN_ID), 'quota.waiting', { until: target });
    await waitUntil(target);
    answer = probe(model);
    if (answer.hasAnswer) return console.log('A cota voltou.');
  }
  throw new Error(`a cota não voltou depois do horário, em ${TRIES} tentativas (${answer.error}). Está tudo salvo.`);
}

/** Better to wait a little than to have the next session cut in the middle. */
async function waitNearLimit() {
  if (!existsSync(USAGE_FILE)) return;
  const { utilization, until, provider } = JSON.parse(readFileSync(USAGE_FILE, 'utf8'));
  // Each agent has its own quota: changing it is a way out of the wait.
  if (provider !== providerOf().id) return;
  const left = until - Date.now();
  if (utilization < loadConfig().onQuota.pauseAt || left <= 0 || left > NEAR_RENEWAL_MS) return;
  console.log(`Cota em ${Math.round(utilization * 100)}%, com renovação às ${timeOf(until)}: esperando antes da próxima etapa.`);
  await notify(Number(process.env.TORVIK_RUN_ID), 'quota.waiting', { until: until + RETRY_MS });
  await waitUntil(until + RETRY_MS);
}

function keepUsage(stream, model) {
  const { id, readSession } = providerOf();
  const { usage, isQuota } = readSession(readFileSync(stream, 'utf8'), model);
  if (usage) writeFileSync(USAGE_FILE, JSON.stringify({ ...usage, provider: id }));
  if (isQuota) console.log('quota');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [command, stream, model] = process.argv.slice(2);
  try {
    if (command === 'after') keepUsage(stream, model);
    else if (command === 'before') await waitNearLimit();
    else if (command === 'recover') await recover(stream, model);
    else throw new Error('uso: quota.mjs <after|before|recover>');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
