// Draws the panel as lines of text, from what progress.mjs read.
import path from 'node:path';

import { costTable, money, tokensText } from './costs.mjs';
import { isRoadmap } from './document.mjs';
import { dateOf, timeOf } from './messages.mjs';
import { attemptLimit, percentOf, readIfExists, streamOf } from './progress.mjs';

const VERSION = '1.0.0';
const AUTHOR = 'Gleydson Santos';
const WIDTH = 74;
const LOG_LINES = 6;
const BAR_WIDTH = 20;
const PREPARING_LINES = 8;
const FEATURE_MARKS = { waiting: '⏳', running: '🔄', done: '✅', failed: '❌', blocked: '⛔' };
const ATTEMPT_MARKS = { running: '🔄', approved: '✅', rejected: '❌', stopped: '⏹️ ' };
const CHECK_TEXTS = {
  lint: 'Rodando o lint',
  testes: 'Rodando os testes',
  dependencias: 'Conferindo as dependências',
  'libs-sem-uso': 'Procurando libs sem uso',
  build: 'Compilando o projeto',
  e2e: 'Rodando os testes de ponta a ponta',
};
const rule = '─'.repeat(WIDTH);
const section = (title) => ['', title, rule];

function duration(ms) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return [seconds / 3600, (seconds % 3600) / 60, seconds % 60]
    .map((part) => String(Math.floor(part)).padStart(2, '0'))
    .join(':');
}

/** A resumed phase may have attempts of another day. */
function clockOf(ms) {
  const date = new Date(ms);
  const time = date.toLocaleTimeString('pt-BR');
  const isToday = date.toDateString() === new Date().toDateString();
  return isToday ? time : `${date.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })} ${time.slice(0, 5)}`;
}

/** Near midnight the quota comes back on another day. */
export const returnText = (until, now) =>
  new Date(until).toDateString() === new Date(now).toDateString() ? `às ${timeOf(until)}` : `em ${dateOf(until)}`;

function describe(tool, input = {}) {
  const file = input.file_path ?? input.notebook_path;
  const relative = file ? path.relative(process.cwd(), file) : '';
  if (tool === 'Edit' || tool === 'Write') return `editando ${relative}`;
  if (tool === 'Read') return `lendo ${relative}`;
  if (tool === 'Bash') return input.description || `rodando ${String(input.command ?? '').split('\n')[0]}`;
  if (tool === 'Grep' || tool === 'Glob') return `procurando ${input.pattern ?? ''}`;
  if (tool === 'Agent' || tool === 'Task') return `chamando o sub-agente ${input.subagent_type ?? ''}`;
  if (tool === 'Skill') return `carregando a skill ${input.skill ?? ''}`;
  return `usando ${tool}`;
}

/** Task markers and the last action of the open session. */
function readActivity(file) {
  const tasks = {};
  let action = null;
  for (const line of readIfExists(file).split('\n')) {
    let event = null;
    try {
      event = JSON.parse(line);
    } catch {
      // A line still being written is not valid JSON yet.
    }
    // Only the main agent: the prompt and subagents may quote the markers.
    if (event?.type !== 'assistant' || event.parent_tool_use_id) continue;
    for (const block of event.message?.content ?? []) {
      if (block.type === 'tool_use') action = describe(block.name, block.input);
      if (block.type !== 'text') continue;
      for (const [, id, mark] of block.text.matchAll(/^RALPH-TASK\s+([\d.]+)\s+(START|DONE)\s*$/gm))
        tasks[id] = mark === 'DONE' ? 'unconfirmed' : 'running';
    }
  }
  return { tasks, action };
}

/** Tasks of the feature. What the agent says is ready waits for the approval. */
function tasksOf({ phases, phase, step }, activity) {
  const live = step?.kind === 'implement' ? activity.tasks : {};
  return phases.flatMap((item) =>
    item.tasks.map((task) => ({
      ...task,
      phase: item.number,
      status: item === phase && task.status !== 'done' ? (live[task.code] ?? task.status) : task.status,
    })),
  );
}

function progressBar(progress) {
  const percent = percentOf(progress);
  const filled = Math.round((percent / 100) * BAR_WIDTH);
  return `${'█'.repeat(filled)}${'░'.repeat(BAR_WIDTH - filled)} ${percent}%`;
}

const questionText = ({ kind, title, doc }) =>
  kind === 'approval'
    ? `❓ ${title} não está aprovada. Escreva "**Status:** aprovada" no topo de ${doc}.`
    : `❓ ${title} falhou. O que fazer?`;

/** Every feature that failed, each one with its reason. */
const failureLines = (failures) =>
  failures.flatMap(({ title, reason, rejection }, index) => [
    `${String(index + 1).padStart(2)}  ${title}: ${reason ?? 'falhou.'}`,
    ...(rejection && rejection !== reason ? [`    ${rejection.split('\n')[0]}`] : []),
  ]);

function statusText({ waitingUntil }, { question, isPaused, step, attempt, now }, { action }, log) {
  if (question) return questionText(question);
  if (waitingUntil) return `⏳ Sem cota. Continua ${returnText(waitingUntil, now)} (faltam ${duration(waitingUntil - now)}).`;
  if (isPaused) return 'Pausado. Aperte [p] para continuar.';
  // Installing libs or running the setup: the log says which.
  if (!attempt) return `Preparando: ${log.split('\n').at(-1).replace(/^\[\w+\] /, '')}`;
  if (step?.kind === 'check') return `${CHECK_TEXTS[step.name] ?? `Rodando a checagem ${step.name}`}...`;
  return `${step?.kind === 'review' ? 'Revisor: ' : ''}${action ?? 'Aguardando o agente'}...`;
}

const continueText = ({ root, document }) =>
  `Rode \`tvk run${isRoadmap(path.join(root, document)) ? '' : ` ${document}`}\` para continuar de onde parou.`;

/** The cost of a session is only known when it ends. */
function sessionText({ session, now }) {
  if (!session) return '-';
  const usd = session.cost_usd;
  const unknown = session.tokens ? tokensText(session.tokens) : 'US$ - (sai no fim da sessão)';
  const time = duration((session.ended_at ?? now) - session.started_at);
  return `${time} · ${usd === null ? unknown : money(usd)}`;
}

const attemptText = ({ status, reason }) =>
  ({
    running: 'Em andamento',
    approved: 'Aprovada',
    rejected: reason,
    stopped: `Interrompida: ${String(reason).split('\n')[0]}`,
  })[status];

function endText({ status, message, isRunning, endedAt }) {
  if (isRunning) return null;
  if (endedAt === null) return '❌ A execução foi interrompida.';
  return `${status === 'success' ? '✅' : '❌'} ${message}`;
}

function header(execution, progress, tasks) {
  const title = `🚀 Harness Torvik v${VERSION}`;
  const author = `por ${AUTHOR}`;
  const { features, now, done, total } = progress;
  const delivered = features.filter(({ status }) => status === 'done').length;
  const unconfirmed = tasks.filter(({ status }) => status === 'unconfirmed').length;
  return [
    `${title}${' '.repeat(Math.max(2, WIDTH - title.length - author.length))}${author}`,
    rule,
    [
      `🕒 ${duration(now - execution.startedAtMs)}`,
      `💰 ${money(features.reduce((sum, { usd }) => sum + (usd ?? 0), 0))}`,
      `📦 ${delivered}/${features.length} funcionalidades`,
      `📋 ${done}/${total} tarefas${unconfirmed > 0 ? ` (+${unconfirmed} a confirmar)` : ''}`,
    ].join('    '),
    progressBar(progress),
  ];
}

function featureLines({ features }) {
  const nameWidth = Math.max(...features.map(({ title }) => title.length), 20);
  return features.map((feature) =>
    [
      FEATURE_MARKS[feature.status],
      `${String(feature.number).padStart(2)}  ${feature.title.padEnd(nameWidth)}`,
      `${feature.done}/${feature.total} tarefas`.padStart(13),
      (feature.ms === null ? '-' : duration(feature.ms)).padStart(11),
      (feature.usd === null ? '-' : money(feature.usd)).padStart(11),
    ].join(' '),
  );
}

const attemptsText = (attempt, limit) =>
  attempt ? `${attempt.number}/${attemptLimit(attempt.number, limit)}` : `-/${limit}`;

function loopLines(execution, progress, tasks) {
  const { features, current, phases, phase, attempt } = progress;
  const inPhase = tasks.filter((task) => task.phase === phase?.number);
  const task =
    ['running', 'pending'].map((wanted) => inPhase.find(({ status }) => status === wanted)).find(Boolean) ?? inPhase.at(-1);
  return [
    `📦 Funcionalidade   ${features.indexOf(current) + 1}/${features.length} · ${current.title}`,
    `🧩 Fase             ${phases.indexOf(phase) + 1}/${phases.length} · ${phase?.title ?? '-'}`,
    `📋 Tarefa           ${task ? `${tasks.indexOf(task) + 1}/${tasks.length} · ${task.title}` : '-'}`,
    `🎯 Tentativa        ${attemptsText(attempt, execution.maxAttempts)}`,
    `🕒 Sessão           ${sessionText(progress)}`,
  ];
}

/** The screen. The spinner goes on one line, filled on every redraw. */
export function drawFrame(execution, progress, log) {
  const activity = readActivity(streamOf(execution, progress));
  const tasks = tasksOf(progress, activity);
  const end = endText(execution);
  const lines = [
    ...header(execution, progress, tasks),
    ...section('📦 FUNCIONALIDADES'),
    ...featureLines(progress),
    ...section('🔁 RALPH LOOP'),
    ...loopLines(execution, progress, tasks),
    '',
  ];
  const spinnerAt = end || progress.isPaused || execution.waitingUntil || progress.question ? null : lines.length;
  lines.push(
    end ?? statusText(execution, progress, activity, log),
    ...(end && execution.status !== 'success' ? [continueText(execution)] : []),
    ...(progress.question?.notice ? `⚠️  ${progress.question.notice}`.split('\n') : []),
    ...((end || progress.question) && progress.failures.length > 0 ? [...section('❌ O QUE FALHOU'), ...failureLines(progress.failures)] : []),
    ...section('📜 LOGS'),
    ...progress.attempts
      .slice(-LOG_LINES)
      .map(
        (item) =>
          `${clockOf(item.ended_at ?? item.started_at)}  ${ATTEMPT_MARKS[item.status]}  Fase ${item.phase} · Tentativa ${item.number} · ${attemptText(item)}`,
      ),
    rule,
  );
  if (end) lines.push(...costTable(execution.root, progress.current.doc));
  return { lines, spinnerAt };
}

/** Before the first phase: installing libs or running the setup. */
export function preparingFrame(log) {
  const lines = log.split('\n').slice(-PREPARING_LINES);
  return { lines: [`🚀 Harness Torvik v${VERSION}`, rule, ...lines, rule, 'Preparando...'], spinnerAt: lines.length + 3 };
}
