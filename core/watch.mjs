// Live panel of the Ralph Loop. Reads what loop.sh writes in .ralph/.
//
// Usage: node core/watch.mjs [--once] [--costs] [--summary] [--run <dir>]
//   (default)  redraws until the execution ends
//   --once     draws one frame
//   --costs    prints the cost per phase and the total
//   --summary  prints one line of JSON, for `vik ps`
// It only reads: closing it does not stop the execution. Keys: p, s and q.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { findExecution, LOG_FILE, PAUSE_FILE, requestStop, setPaused } from './execution.mjs';

const VERSION = '1.0.0';
const AUTHOR = 'Gleydson Santos';
const TICK_MS = 120;
const RELOAD_MS = 1000;
const WIDTH = 74;
const LOG_LINES = 6;
const SPINNER = '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏';
const FEATURE_MARKS = {
  waiting: '⏳',
  running: '🔄',
  done: '✅',
  failed: '❌',
  blocked: '⛔',
};
const CHECK_TEXTS = {
  lint: 'Rodando o lint',
  testes: 'Rodando os testes',
  dependencias: 'Conferindo as dependências',
  'libs-sem-uso': 'Procurando libs sem uso',
  build: 'Compilando o projeto',
  e2e: 'Rodando os testes de ponta a ponta',
};

const args = process.argv.slice(2);
const once = args.includes('--once');
const onlyCosts = args.includes('--costs');
const runArg = args.includes('--run') ? args[args.indexOf('--run') + 1] : null;
const onlySummary = args.includes('--summary');
const isLive = !once && !onlyCosts && !onlySummary && process.stdout.isTTY;
const hasKeys = isLive && process.stdin.isTTY;
const ROOT = process.cwd();
const PREPARING_LINES = 8;

function readText(file) {
  return existsSync(file) ? readFileSync(file, 'utf8') : '';
}

/** A line still being written is not valid JSON yet: skip it. */
function readJsonLines(file) {
  return readText(file)
    .split('\n')
    .flatMap((line) => {
      try {
        const value = JSON.parse(line);
        return value && typeof value === 'object' ? [value] : [];
      } catch {
        return [];
      }
    });
}

function currentRunDir() {
  return runArg ?? readText('.ralph/current').trim();
}

/** The reviewer numbers each problem in a bold title: "**1. ...**". */
function reviewReasons(file) {
  let result = '';
  try {
    result = String(JSON.parse(readText(file)).result ?? '');
  } catch {
    // Missing or cut file: the panel says there is no reason.
  }
  const titles = [...result.matchAll(/^\*\*\s*\d+\.\s*(.+?)\*\*\s*$/gm)].map(
    ([, title]) => title,
  );
  if (titles.length > 0) return titles;
  const first = result
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line && line !== 'REPROVADO');
  return [first ?? 'sem motivo informado'];
}

/** Why one attempt was rejected, from the files loop.sh wrote for it. */
function rejectionReasons(runDir, n, attempt, checks) {
  if (checks.revisor === 'fail') {
    const file = path.join(runDir, `fase-${n}-revisao-${attempt}.json`);
    return reviewReasons(file).map((reason) => `revisor: ${reason}`);
  }
  const report = readText(
    path.join(runDir, `fase-${n}-checagens-${attempt}.md`),
  );
  const commands = [...report.matchAll(/^### Falhou: (.+)$/gm)];
  if (commands.length > 0)
    return commands.map(([, command]) => `checagem: ${command} falhou`);
  return Object.entries(checks)
    .filter(([, status]) => status === 'fail')
    .map(([name]) => `checagem: ${name} falhou`);
}

/** Records the attempt that just ended, if it was rejected. */
function recordRejection(run, phase, retried) {
  const checks = run.checks[phase.n] ?? {};
  const statuses = Object.values(checks);
  let reasons = [];
  if (statuses.includes('fail')) {
    reasons = rejectionReasons(run.dir, phase.n, phase.attempt, checks);
  } else if (retried && statuses.length > 0 && !('revisor' in checks)) {
    // loop.sh only skips the review of green checks when there is no new test.
    reasons = ['não há teste novo ou alterado que comprove a fase'];
  }
  if (reasons.length > 0) {
    logAttempt(run, phase, '❌', reasons.join(' | '));
  }
}

/** One log line per attempt, updated as the attempt goes. */
function logAttempt(run, phase, mark, text, t) {
  const key = `${phase.n}.${phase.attempt}`;
  let entry = run.log.find((item) => item.key === key);
  if (!entry) {
    entry = { key, t };
    run.log.push(entry);
  }
  entry.mark = mark;
  entry.t = t ?? entry.failedAt ?? entry.t;
  entry.text = `Fase ${phase.n} · Tentativa ${phase.attempt} · ${text}`;
}

function loadRun(runDir) {
  const run = {
    dir: runDir,
    doc: '',
    startedAt: null,
    phases: [],
    checks: {},
    streams: {},
    log: [],
    roadmapState: '',
    paused: false,
    current: null,
    end: null,
  };
  for (const event of readJsonLines(path.join(runDir, 'events.jsonl'))) {
    const phase = run.phases.find(({ n }) => n === event.n);
    if (event.type === 'run') {
      run.doc = event.doc;
      run.roadmapState = event.roadmapState ?? '';
      run.startedAt = event.t;
      run.maxAttempts = event.maxAttempts;
      run.phases = event.phases.map((item) => ({
        ...item,
        status: 'pending',
        attempt: 0,
      }));
    } else if (event.type === 'phase' && phase) {
      if (phase.attempt > 0) {
        const retried =
          event.status === 'running' ||
          (event.status === 'failed' && phase.attempt === run.maxAttempts);
        recordRejection(run, phase, retried);
      }
      phase.status = event.status;
      phase.attempt = event.attempt ?? phase.attempt;
      run.current = event.n;
      if (event.status === 'running') {
        run.checks[event.n] = {};
        logAttempt(run, phase, '🔄', 'Em andamento', event.t);
      } else if (event.status === 'done') {
        logAttempt(run, phase, '✅', 'Aprovada', event.t);
      }
    } else if (event.type === 'check') {
      (run.checks[event.n] ??= {})[event.name] = event.status;
      const entry = run.log.find(
        ({ key }) => key === `${event.n}.${phase?.attempt}`,
      );
      if (entry && event.status === 'fail') entry.failedAt = event.t;
    } else if (event.type === 'stream') {
      (run.streams[event.n] ??= []).push({
        file: event.file,
        role: event.role,
        t: event.t,
        attempt: phase?.attempt,
      });
    } else if (event.type === 'pause') {
      run.paused = event.status === 'waiting';
    } else if (event.type === 'end') {
      run.end = event;
    }
  }
  return run;
}

function describe(tool, input = {}) {
  const file = input.file_path ?? input.notebook_path;
  const relative = file ? path.relative(process.cwd(), file) : '';
  if (tool === 'Edit' || tool === 'Write') return `editando ${relative}`;
  if (tool === 'Read') return `lendo ${relative}`;
  if (tool === 'Bash' && input.description) return input.description;
  if (tool === 'Bash')
    return `rodando ${String(input.command ?? '').split('\n')[0]}`;
  if (tool === 'Grep' || tool === 'Glob')
    return `procurando ${input.pattern ?? ''}`;
  if (tool === 'Agent' || tool === 'Task')
    return `chamando o sub-agente ${input.subagent_type ?? ''}`;
  if (tool === 'Skill') return `carregando a skill ${input.skill ?? ''}`;
  return `usando ${tool}`;
}

/** Task markers and last actions of the sessions of one phase. */
function readActivity(streams = []) {
  const tasks = {};
  const actions = [];
  for (const { file, role } of streams) {
    for (const event of readJsonLines(file)) {
      // Only the main agent: the prompt and subagents may quote the markers.
      if (event.type !== 'assistant' || event.parent_tool_use_id) continue;
      for (const block of event.message?.content ?? []) {
        if (block.type === 'tool_use') {
          actions.push(describe(block.name, block.input));
        } else if (block.type === 'text' && role === 'implement') {
          for (const [, id, mark] of block.text.matchAll(
            /^RALPH-TASK\s+([\d.]+)\s+(START|DONE)\s*$/gm,
          )) {
            tasks[id] = mark === 'DONE' ? 'done' : 'running';
          }
        }
      }
    }
  }
  return { tasks, actions: actions.slice(-2).reverse() };
}

/** Ledger of every run: a resumed loop keeps the cost of the phases already done. */
function readCosts(doc) {
  const rows = readText('.ralph/costs.tsv')
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [rowDoc, run, phase, role, attempt, usd, durationMs] =
        line.split('\t');
      return {
        doc: rowDoc,
        run,
        phase: Number(phase),
        role,
        attempt: Number(attempt),
        usd: usd === '' ? null : Number(usd),
        durationMs: Number(durationMs) || 0,
      };
    });
  return rows.filter((row) => row.doc === doc);
}

function summarize(rows) {
  const sum = (items) =>
    items.reduce((total, row) => total + (row.usd ?? 0), 0);
  return {
    sessions: rows.length,
    unknown: rows.filter((row) => row.usd === null).length,
    attempts: rows.filter((row) => row.role === 'implement').length,
    implement: sum(rows.filter((row) => row.role === 'implement')),
    review: sum(rows.filter((row) => row.role === 'review')),
    total: sum(rows),
    durationMs: rows.reduce((total, row) => total + row.durationMs, 0),
  };
}

const money = (value) => `US$ ${value.toFixed(2)}`;

function clock(ms) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(seconds / 60);
  return `${String(minutes).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
}

function costTable(doc) {
  const rows = readCosts(doc);
  if (rows.length === 0) return ['Custo: nenhuma sessão registrada.'];

  const line = (label, { attempts, implement, review, total, durationMs }) =>
    [
      label.padEnd(8),
      String(attempts).padStart(10),
      money(implement).padStart(15),
      money(review).padStart(13),
      money(total).padStart(13),
      clock(durationMs).padStart(8),
    ].join('');
  const phases = [...new Set(rows.map((row) => row.phase))].sort(
    (a, b) => a - b,
  );
  const whole = summarize(rows);
  return [
    `Custo de ${doc} (todas as execuções)`,
    'Fase    Tentativas  Implementação      Revisão        Total   Tempo',
    ...phases.map((n) =>
      line(`${n}`, summarize(rows.filter((row) => row.phase === n))),
    ),
    line('Total', whole),
    ...(whole.unknown > 0
      ? [
          `${whole.unknown} sessão(ões) sem custo informado: o total está incompleto.`,
        ]
      : []),
    'Valores estimados pelo Claude Code; não são a fatura.',
  ];
}

const readState = (file) => {
  try {
    return JSON.parse(readText(file));
  } catch {
    return null;
  }
};

/** Tasks of the run, in order, each one marked as done, running or pending. */
function tasksOf(run) {
  return run.phases.flatMap((phase) => {
    const finished = phase.status === 'done' || phase.status === 'skipped';
    const marks = finished ? {} : readActivity(run.streams[phase.n]).tasks;
    return phase.tasks.map((task) => ({
      ...task,
      phase: phase.n,
      status: finished ? 'done' : (marks[task.id] ?? 'pending'),
    }));
  });
}

/**
 * The features of this execution: the ones delivered before it are left out.
 * Without a roadmap, the only feature is the document of the run.
 */
function featuresOf(run, tasks) {
  const state = run.roadmapState ? readState(run.roadmapState) : null;
  const features = state?.features.some(({ doc }) => doc === run.doc)
    ? state.features
    : [
        {
          doc: run.doc,
          name: path.basename(run.doc, '.md').replace(/^fases-/, ''),
          startedAt: run.startedAt,
        },
      ];
  const now = Date.now() / 1000;
  return {
    startedAt: state?.startedAt ?? run.startedAt,
    features: features.map((feature) => {
      const current = feature.doc === run.doc;
      const rows = readCosts(feature.doc);
      let { status, done = 0, total = 0, endedAt } = feature;
      if (current) {
        done = tasks.filter((task) => task.status === 'done').length;
        total = tasks.length;
        endedAt = run.end?.t;
        status = !run.end
          ? 'running'
          : run.end.status === 'success'
            ? 'done'
            : 'failed';
      }
      return {
        name: feature.name,
        current,
        status,
        done,
        total,
        seconds: feature.startedAt
          ? (endedAt ?? now) - feature.startedAt
          : null,
        usd:
          status !== 'waiting' && rows.length > 0
            ? summarize(rows).total
            : null,
      };
    }),
  };
}

function duration(seconds) {
  const whole = Math.max(0, Math.floor(seconds));
  return [whole / 3600, (whole % 3600) / 60, whole % 60]
    .map((part) => String(Math.floor(part)).padStart(2, '0'))
    .join(':');
}

const rule = '─'.repeat(WIDTH);
const section = (title) => ['', title, rule];

function progressBar(done, total) {
  const ratio = total > 0 ? done / total : 0;
  const filled = Math.round(ratio * 20);
  return `${'█'.repeat(filled)}${'░'.repeat(20 - filled)} ${Math.round(ratio * 100)}%`;
}

/** What is happening now, in one line. */
function statusText(run, phase) {
  if (run.paused) return 'Pausado. Aperte [p] para continuar.';
  const running = Object.entries(run.checks[phase?.n] ?? {}).find(
    ([, status]) => status === 'run',
  )?.[0];
  if (running && running !== 'revisor')
    return `${CHECK_TEXTS[running] ?? `Rodando a checagem ${running}`}...`;
  const [action] = readActivity(run.streams[phase?.n]?.slice(-1)).actions;
  const prefix = running === 'revisor' ? 'Revisor: ' : '';
  return `${prefix}${action ?? 'Aguardando o agente'}...`;
}

/** The running session: its cost is only known when it ends. */
function sessionText(run, phase) {
  const stream = run.streams[phase?.n]?.at(-1);
  if (!stream) return '-';
  const row = readCosts(run.doc).find(
    (item) =>
      item.run === path.basename(run.dir) &&
      item.phase === phase.n &&
      item.role === stream.role &&
      item.attempt === stream.attempt,
  );
  const seconds = row
    ? row.durationMs / 1000
    : (run.end?.t ?? Date.now() / 1000) - stream.t;
  const usd = row?.usd;
  return `${duration(seconds)} · ${usd == null ? 'US$ - (sai no fim da sessão)' : money(usd)}`;
}

/** What the keys do now. */
function keysText(run) {
  if (isStopping) return 'Parando...';
  if (isConfirmingStop) return 'Parar a execução? [s] sim    [qualquer outra tecla] não';
  const waiting = existsSync(PAUSE_FILE);
  const notice = waiting && !run?.paused ? '    ⏸ vai pausar antes da próxima etapa' : '';
  return `[p] ${waiting ? 'continuar' : 'pausar'}    [s] parar    [q] fechar o painel${notice}`;
}

/** Before the first phase: installing libs or running the setup. */
function preparingFrame() {
  const lines = readText(LOG_FILE).trimEnd().split('\n').slice(-PREPARING_LINES);
  return { lines: [`🚀 Harness Torvik v${VERSION}`, rule, ...lines, rule, 'Preparando...'], spinnerAt: lines.length + 3 };
}

/** For `vik ps`: the columns of one project. */
function summaryOf(run) {
  const tasks = tasksOf(run);
  const { features } = featuresOf(run, tasks);
  const sum = (key) => features.reduce((total, feature) => total + (feature[key] ?? 0), 0);
  const phase = run.phases.find(({ n }) => n === run.current) ?? run.phases.at(0);
  const running = Object.entries(run.checks[phase?.n] ?? {}).find(([, status]) => status === 'run')?.[0];
  const activity = { undefined: 'implementando', revisor: 'revisando' }[running] ?? 'conferindo';
  const total = sum('total');
  return {
    feature: features.find(({ current }) => current).name,
    phase: `fase ${run.phases.indexOf(phase) + 1} de ${run.phases.length}`,
    status: run.end ? 'entre etapas' : run.paused ? 'pausado' : activity,
    percent: total > 0 ? `${Math.round((sum('done') / total) * 100)}%` : '-',
  };
}

/** The screen, except the spinner line, which is filled on every redraw. */
function frame(run) {
  const tasks = tasksOf(run);
  const { startedAt, features } = featuresOf(run, tasks);
  const sum = (key) =>
    features.reduce((total, feature) => total + (feature[key] ?? 0), 0);
  const delivered = features.filter(({ status }) => status === 'done').length;
  const title = `🚀 Harness Torvik v${VERSION}`;
  const author = `por ${AUTHOR}`;
  const nameWidth = Math.max(...features.map(({ name }) => name.length), 20);

  const lines = [
    `${title}${' '.repeat(Math.max(2, WIDTH - title.length - author.length))}${author}`,
    rule,
    [
      `🕒 ${duration((run.end?.t ?? Date.now() / 1000) - startedAt)}`,
      `💰 ${money(sum('usd'))}`,
      `📦 ${delivered}/${features.length} funcionalidades`,
      `📋 ${sum('done')}/${sum('total')} tarefas`,
    ].join('     '),
    progressBar(sum('done'), sum('total')),
    ...section('📦 FUNCIONALIDADES'),
    ...features.map((feature, index) =>
      [
        FEATURE_MARKS[feature.status],
        `${String(index + 1).padStart(2)}  ${feature.name.padEnd(nameWidth)}`,
        `${feature.done}/${feature.total} tarefas`.padStart(13),
        (feature.seconds === null ? '-' : duration(feature.seconds)).padStart(
          11,
        ),
        (feature.usd === null ? '-' : money(feature.usd)).padStart(11),
      ].join(' '),
    ),
  ];

  const index = features.findIndex(({ current }) => current);
  const phase =
    run.phases.find(({ n }) => n === run.current) ?? run.phases.at(0);
  const position = run.phases.indexOf(phase) + 1;
  const inPhase = tasks.filter((task) => task.phase === phase?.n);
  const task =
    inPhase.find(({ status }) => status === 'running') ??
    inPhase.find(({ status }) => status === 'pending') ??
    inPhase.at(-1);

  lines.push(
    ...section('🔁 RALPH LOOP'),
    `📦 Funcionalidade   ${index + 1}/${features.length} · ${features[index].name}`,
    `🧩 Fase             ${position}/${run.phases.length} · ${phase?.title ?? '-'}`,
    `📋 Tarefa           ${task ? `${tasks.indexOf(tasks.find(({ id }) => id === task.id)) + 1}/${tasks.length} · ${task.title}` : '-'}`,
    `🎯 Tentativa        ${phase?.attempt || '-'}/${run.maxAttempts}`,
    `🕒 Sessão           ${sessionText(run, phase)}`,
    '',
  );
  const spinnerAt = lines.length;
  lines.push(
    run.end
      ? `${run.end.status === 'success' ? '✅' : '❌'} ${run.end.message}`
      : statusText(run, phase),
  );

  lines.push(
    ...section('📜 LOGS'),
    ...run.log
      .slice(-LOG_LINES)
      .map(
        (entry) =>
          `${new Date(entry.t * 1000).toLocaleTimeString('pt-BR')}  ${entry.mark}  ${entry.text}`,
      ),
    rule,
  );
  if (run.end) lines.push(...costTable(run.doc));
  return { lines, spinnerAt: run.end || run.paused ? null : spinnerAt };
}

let screen = null;
let loadedAt = 0;
let step = 0;
let drawn = false;
let isConfirmingStop = false;
let isStopping = false;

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

/** The run of this execution, or null while it is still being prepared. */
function readCurrentRun(execution) {
  const runDir = currentRunDir();
  const run = runDir ? loadRun(runDir) : null;
  if (!run?.startedAt) return null;
  if (!execution || runArg) return run;
  if (run.startedAt < execution.startedAt) return null;
  if (!execution.isRunning && !run.end) {
    // Killed, or the machine was turned off: nobody recorded the end.
    const last = readJsonLines(path.join(runDir, 'events.jsonl')).at(-1);
    run.end = { status: 'failure', message: 'A execução foi interrompida.', t: last.t };
  }
  return run;
}

/** Draws one screen. Returns the exit code, or null to keep going. */
function redraw() {
  const execution = findExecution(ROOT);
  const run = readCurrentRun(execution);
  if (onlySummary) {
    const preparing = { feature: '-', phase: '-', status: 'preparando', percent: '-' };
    console.log(JSON.stringify(run ? summaryOf(run) : preparing));
    return 0;
  }
  if (!run && !execution?.isRunning) {
    if (!execution) {
      console.log('Nenhuma execução encontrada neste projeto. Use `vik run` para começar.');
      return 1;
    }
    console.log(`A execução parou antes da primeira fase:\n${readText(LOG_FILE).trimEnd()}`);
    return 1;
  }
  if (onlyCosts) {
    console.log(costTable(run.doc).join('\n'));
    return 0;
  }
  screen = run ? frame(run) : preparingFrame();
  const goesOn = execution ? execution.isRunning : !run.end;
  if (goesOn && hasKeys) screen.lines.push(keysText(run));
  loadedAt = Date.now();
  draw(isLive);
  if (goesOn && !once) return null;
  return run?.end?.status === 'failure' ? 1 : 0;
}

/** Reads the files at most once a second; the spinner turns in between. */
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
