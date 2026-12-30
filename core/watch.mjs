// Live panel of the execution of this project.
//
// Usage: node core/watch.mjs [--once]
//   (default)  redraws until the execution ends
//   --once     draws one frame
// It only reads, except for the answers of the user: closing it does not stop
// the execution. Keys: p, s and q, and the ones of the menu after a failure.
import { existsSync } from 'node:fs';

import { findExecution, LOG_FILE, PAUSE_FILE, requestStop, retryExecution, setPaused } from './execution.mjs';
import { drawFrame, preparingFrame } from './frame.mjs';
import { notificationWarning } from './notifier.mjs';
import { PanelMenu } from './panel-menu.mjs';
import { readIfExists, readProgress } from './progress.mjs';
import { answerQuestion, cancelCountdown } from './questions.mjs';

const TICK_MS = 120;
const RELOAD_MS = 1000;
const SPINNER = '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏';
const CTRL_C = '\x03';
const ROOT = process.cwd();
const once = process.argv.includes('--once');
const isLive = !once && process.stdout.isTTY;
const hasKeys = isLive && process.stdin.isTTY;
const warning = notificationWarning(ROOT);
const menu = new PanelMenu();

let screen = null;
let execution = null;
let progress = null;
let questionId = null;
let isConfirmingStop = false;
let isStopping = false;
let notice = '';
let loadedAt = 0;
let step = 0;
let drawn = false;

const widthOf = () => process.stdout.columns || 100;
const failedNames = () => (progress?.failures ?? []).map(({ name }) => name);
/** The user who stopped it already knows what happened. */
const canRetry = () =>
  hasKeys && !execution.isRunning && execution.status === 'failure' && !execution.isStoppedByUser && failedNames().length > 0;

/** What the keys do now. */
function keysText() {
  if (isStopping) return 'Parando...';
  if (isConfirmingStop) return 'Parar a execução? [s] sim    [qualquer outra tecla] não';
  const waiting = existsSync(PAUSE_FILE);
  const pauseNotice = waiting && !progress?.isPaused ? '    ⏸ vai pausar antes da próxima etapa' : '';
  return `[p] ${waiting ? 'continuar' : 'pausar'}    [s] parar    [q] fechar o painel${pauseNotice}`;
}

function footer() {
  const lines = [];
  if (execution.isRunning) {
    if (warning) lines.push(`🔕 ${warning}`);
    if (progress?.question) lines.push(...menu.questionLines(progress.question, widthOf()));
    else if (hasKeys) lines.push(keysText());
  } else if (canRetry()) lines.push('', ...menu.endLines(failedNames(), widthOf()));
  if (notice) lines.push(notice);
  return lines;
}

function draw(clear) {
  const width = widthOf();
  const text = screen.lines
    .map((line, index) => {
      const full = index === screen.spinnerAt ? `${SPINNER[step % SPINNER.length]} ${line}` : line;
      const cut = full.length > width ? `${full.slice(0, width - 1)}…` : full;
      // Erasing line by line avoids the flicker of clearing the whole screen.
      return clear ? `${cut}\x1b[K` : cut;
    })
    .join('\n');
  const start = clear ? `\x1b[H${drawn ? '' : '\x1b[2J'}` : '';
  drawn = true;
  process.stdout.write(`${start}${text}\n${clear ? '\x1b[J' : ''}`);
}

/** Draws one screen. Returns the exit code, or null to keep going. */
function redraw() {
  execution = findExecution(ROOT);
  if (!execution) {
    console.log('Nenhuma execução encontrada neste projeto. Use `vik run` para começar.');
    return 1;
  }
  const { isRunning, status } = execution;
  progress = readProgress(execution);
  if (progress?.question?.id !== questionId && isRunning) {
    questionId = progress?.question?.id;
    menu.reset();
  }
  const hasStarted = progress?.attempt || progress?.question || progress?.failures.length > 0;
  const log = hasStarted ? '' : readIfExists(LOG_FILE).trimEnd();
  if (!isRunning && status !== 'success' && !hasStarted) {
    console.log(`A execução parou antes da primeira fase:\n${log}`);
    return 1;
  }
  screen = progress ? drawFrame(execution, progress, log) : preparingFrame(log);
  screen.lines.push(...footer());
  loadedAt = Date.now();
  draw(isLive);
  if (canRetry() || (isRunning && !once)) return null;
  return isRunning || status === 'success' ? 0 : 1;
}

/** Reads the database at most once a second; the spinner turns in between. */
function tick() {
  step += 1;
  if (!screen || Date.now() - loadedAt >= RELOAD_MS) return redraw();
  draw(isLive);
  return null;
}

let timer = null;
function leave(code) {
  clearInterval(timer);
  if (hasKeys) process.stdin.setRawMode(false);
  process.stdin.pause();
  process.exitCode = code;
}

function close() {
  leave(execution.isRunning ? 0 : 1);
  if (execution.isRunning) console.log('A execução continua. Use `vik watch` para reabrir e `vik stop` para parar.');
}

function onQuestionKey(data) {
  const { question } = progress;
  if (question.deadline !== null) cancelCountdown(question.id);
  const answer = menu.press(data, { kind: question.kind });
  if (answer) answerQuestion(question.id, answer.action, answer.guidance);
}

function onEndKey(data) {
  const names = failedNames();
  const answer = menu.press(data, { kind: 'end', names });
  if (!answer) return;
  menu.reset();
  retryExecution(execution, progress.failures, answer);
}

function onRunningKey(key) {
  if (isConfirmingStop) {
    isConfirmingStop = false;
    if (key === 's' && execution.isRunning) {
      isStopping = true;
      requestStop(execution);
    }
  } else if (key === 'p') setPaused(ROOT, !existsSync(PAUSE_FILE));
  else if (key === 's') isConfirmingStop = !isStopping;
}

/** Raw mode turns off the terminal's own Ctrl+C: here it only closes the panel. */
function onKey(buffer) {
  const data = String(buffer);
  const key = data.toLowerCase();
  if (data === CTRL_C || (key === 'q' && menu.draft === null && !isConfirmingStop)) return close();
  notice = '';
  try {
    if (!execution.isRunning) onEndKey(data);
    else if (progress?.question) onQuestionKey(data);
    else onRunningKey(key);
  } catch (error) {
    notice = `❌ ${error.message}`;
  }
  const code = redraw();
  if (code !== null) leave(code);
}

const firstCode = redraw();
if (firstCode !== null) process.exitCode = firstCode;
else {
  if (hasKeys) {
    process.stdin.setRawMode(true);
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', onKey);
  }
  timer = setInterval(
    () => {
      const code = tick();
      if (code !== null) leave(code);
    },
    isLive ? TICK_MS : RELOAD_MS,
  );
}
