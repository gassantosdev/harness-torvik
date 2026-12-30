// The lack of quota is a wait, not a failure.
//
// Called by loop.sh, from the root of the project:
//   quota.mjs after <stream>            keeps the usage; prints "quota" if the session ended for lack of it
//   quota.mjs before                    near the limit and near the renewal, waits for it
//   quota.mjs recover <stream> <model>  returns when there is quota again; fails if it is not worth waiting
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import { loadConfig, toMs } from './config.mjs';
import { notify } from './notifications.mjs';
import { setWaiting } from './runs.mjs';

const USAGE_FILE = '.ralph/limits.json';
const RATE_LIMITED = 429;
const TRIES = 5;
const NEAR_RENEWAL_MS = 30 * 60_000;
const PROBE_TIMEOUT_MS = 120_000;
const POLL_MS = 1000;
// The clock of the server may be a little behind. The tests shorten it.
const RETRY_MS = Number(process.env.RALPH_QUOTA_RETRY ?? 60) * 1000;

/** The last limits and the result of a session, from the events of Claude Code. */
export function readSession(text) {
  let limits = null;
  let result = null;
  for (const line of text.split('\n')) {
    if (!line.includes('"rate_limit_event"') && !line.includes('"result"')) continue;
    let event = null;
    try {
      event = JSON.parse(line);
    } catch {
      // Cut when the session was stopped.
    }
    if (event?.type === 'rate_limit_event') limits = event.rate_limit_info ?? limits;
    if (event?.type === 'result') result = event;
  }
  const isRejected = limits?.status === 'rejected';
  const windows = Object.entries(limits?.unifiedWindows ?? {}).filter(([, { status }]) => status === 'rejected');
  if (windows.length === 0 && isRejected) windows.push([limits.rateLimitType ?? '', limits]);
  const renewals = windows.map(([, { resetsAt }]) => resetsAt).filter(Number.isFinite);
  const fiveHour = limits?.unifiedWindows?.five_hour ?? (limits?.rateLimitType === 'five_hour' ? limits : null);
  return {
    isQuota: Boolean(result?.is_error) && (result.api_error_status === RATE_LIMITED || isRejected),
    isWeekly: windows.some(([name]) => name.startsWith('seven_day')),
    // All of them have to be back.
    until: renewals.length > 0 ? Math.max(...renewals) * 1000 : null,
    usage: fiveHour ? { utilization: fiveHour.utilization ?? null, until: fiveHour.resetsAt * 1000 } : null,
    error: result?.is_error ? String(result.result ?? '') : null,
    hasAnswer: Boolean(result) && !result.is_error,
  };
}

const timeOf = (ms) => new Date(ms).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
const dateOf = (ms) =>
  `${new Date(ms).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })} às ${timeOf(ms)}`;

/** By the clock: a suspended computer does not make the wait longer. */
async function waitUntil(target) {
  const runId = Number(process.env.TORVIK_RUN_ID);
  setWaiting(runId, target);
  while (Date.now() < target) await sleep(Math.min(POLL_MS, Math.max(1, target - Date.now())));
  setWaiting(runId, null);
}

/** The smallest call there is, on the model of the step: each one may have its own limit. */
export function probe(model) {
  const { stdout, stderr, error } = spawnSync(
    process.env.RALPH_AGENT_CMD || 'claude',
    [
      ...['-p', 'Responda apenas: ok', '--model', model, '--output-format', 'stream-json', '--verbose'],
      ...['--safe-mode', '--tools', '', '--strict-mcp-config', '--no-session-persistence'],
      ...['--system-prompt', 'Responda apenas: ok'],
    ],
    { encoding: 'utf8', timeout: PROBE_TIMEOUT_MS, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  const session = readSession(stdout ?? '');
  return { ...session, error: session.error ?? (error?.message || stderr?.trim() || 'sem resposta') };
}

const weeklyError = ({ until }) =>
  new Error(`limite semanal atingido.${until ? ` A cota volta em ${dateOf(until)}.` : ''} Está tudo salvo: rode de novo depois disso.`);

async function recover(stream, model) {
  const { maxWait } = loadConfig().onQuota;
  const limit = Date.now() + toMs(maxWait);
  let last = readSession(readFileSync(stream, 'utf8'));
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
  const { utilization, until } = JSON.parse(readFileSync(USAGE_FILE, 'utf8'));
  const left = until - Date.now();
  if (utilization < loadConfig().onQuota.pauseAt || left <= 0 || left > NEAR_RENEWAL_MS) return;
  console.log(`Cota em ${Math.round(utilization * 100)}%, com renovação às ${timeOf(until)}: esperando antes da próxima etapa.`);
  await notify(Number(process.env.TORVIK_RUN_ID), 'quota.waiting', { until: until + RETRY_MS });
  await waitUntil(until + RETRY_MS);
}

function keepUsage(stream) {
  const { usage, isQuota } = readSession(readFileSync(stream, 'utf8'));
  if (usage) writeFileSync(USAGE_FILE, JSON.stringify(usage));
  if (isQuota) console.log('quota');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [command, stream, model] = process.argv.slice(2);
  try {
    if (command === 'after') keepUsage(stream);
    else if (command === 'before') await waitNearLimit();
    else if (command === 'recover') await recover(stream, model);
    else throw new Error('uso: quota.mjs <after|before|recover>');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
