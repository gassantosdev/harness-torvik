// Live panel of the execution of this project.
//
// Usage: node core/watch.mjs [--once]
//   (default)  redraws until the execution ends
//   --once     draws one frame
// It only reads: closing it does not stop the execution. Keys: p, s and q.
import { existsSync } from 'node:fs';

import { findExecution, LOG_FILE, PAUSE_FILE, requestStop, setPaused } from './execution.mjs';
import { drawFrame, preparingFrame } from './frame.mjs';
import { notificationWarning } from './notifier.mjs';
import { readIfExists, readProgress } from './progress.mjs';

const TICK_MS = 120;
const RELOAD_MS = 1000;
const SPINNER = '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏';
const ROOT = process.cwd();
const once = process.argv.includes('--once');
const isLive = !once && process.stdout.isTTY;
const hasKeys = isLive && process.stdin.isTTY;
const warning = notificationWarning(ROOT);

let screen = null;
let loadedAt = 0;
let step = 0;
let drawn = false;
let isConfirmingStop = false;
let isStopping = false;

/** What the keys do now. */
function keysText(progress) {
  if (isStopping) return 'Parando...';
  if (isConfirmingStop) return 'Parar a execução? [s] sim    [qualquer outra tecla] não';
  const waiting = existsSync(PAUSE_FILE);
  const notice = waiting && !progress?.isPaused ? '    ⏸ vai pausar antes da próxima etapa' : '';
  return `[p] ${waiting ? 'continuar' : 'pausar'}    [s] parar    [q] fechar o painel${notice}`;
}

function draw(clear) {
  const width = process.stdout.columns || 100;
  const text = screen.lines
    .map((line, index) => {
      const full =
        index === screen.spinnerAt
          ? `${SPINNER[step % SPINNER.length]} ${line}`
          : line;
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
  const execution = findExecution(ROOT);
  if (!execution) {
    console.log('Nenhuma execução encontrada neste projeto. Use `vik run` para começar.');
    return 1;
  }
  const { isRunning, status } = execution;
  const progress = readProgress(execution);
  const log = progress?.attempt ? '' : readIfExists(LOG_FILE).trimEnd();
  if (!isRunning && status !== 'success' && !progress?.attempt) {
    console.log(`A execução parou antes da primeira fase:\n${log}`);
    return 1;
  }
  screen = progress ? drawFrame(execution, progress, log) : preparingFrame(log);
  if (isRunning && warning) screen.lines.push(`🔕 ${warning}`);
  if (isRunning && hasKeys) screen.lines.push(keysText(progress));
  loadedAt = Date.now();
  draw(isLive);
  if (isRunning && !once) return null;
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

/** Raw mode turns off the terminal's own Ctrl+C: here it only closes the panel. */
function onKey(data) {
  const key = String(data).toLowerCase();
  if (isConfirmingStop) {
    isConfirmingStop = false;
    const execution = findExecution(ROOT);
    if (key === 's' && execution?.isRunning) {
      isStopping = true;
      requestStop(execution);
    }
  } else if (key === 'q' || key === '\x03') {
    leave(0);
    console.log('A execução continua. Use `vik watch` para reabrir e `vik stop` para parar.');
    return;
  } else if (key === 'p') setPaused(ROOT, !existsSync(PAUSE_FILE));
  else if (key === 's') isConfirmingStop = !isStopping;
  const code = redraw();
  if (code !== null) leave(code);
}

const firstCode = redraw();
if (firstCode !== null) process.exitCode = firstCode;
else {
  if (hasKeys) {
    process.stdin.setRawMode(true);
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
