// Runs the features of a roadmap in order and keeps the delivery records.
//
// Usage:
//   node core/roadmap.mjs run [roadmap.md] [--pr]
//   node core/roadmap.mjs status [roadmap.md]
//   node core/roadmap.mjs record ...   (called by loop.sh only)
//
// Each feature gets its own branch. A new branch starts from the last feature
// delivered and not merged yet (or from the base branch), so the roadmap with
// the status of the previous ones travels along. Merge in roadmap order.
import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { stopOrphanAgent } from './agent-process.mjs';
import { applyConfig, loadConfig } from './config.mjs';
import { saveFeatureStatus, savePlan } from './history.mjs';
import { isolate } from './isolation.mjs';
import { collect } from './resume.mjs';
import { claimRun, endRun } from './runs.mjs';
import { clean, isDirty, saveWork } from './workpoint.mjs';

const LOOP = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  'loop.sh',
);
/** The features of this execution, for the panel. */
const STATE = '.ralph/roadmap-run.json';
/** Phases committed by the loop, written by loop.sh. */
const LEDGER = '.ralph/phases.tsv';
/** Exit code of loop.sh for errors that stop every feature: quota, budget. */
const FATAL = 3;

const git = (...args) =>
  execFileSync('git', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });

function tryGit(...args) {
  try {
    return git(...args);
  } catch {
    return null;
  }
}

// A delivered feature lives in <specs>/entregas/<name>/fases.md.
const isArchived = (doc) =>
  path.basename(doc) === 'fases.md' &&
  path.basename(path.dirname(path.dirname(doc))) === 'entregas';
const slugOf = (doc) =>
  isArchived(doc)
    ? path.basename(path.dirname(doc))
    : path.basename(doc, '.md').replace(/^fases-/, '');
/** The path before the delivery: the ledger of phases carries it. */
const originalOf = (doc) =>
  isArchived(doc)
    ? path.join(path.dirname(doc), '..', '..', `fases-${slugOf(doc)}.md`)
    : doc;
const phasesOf = (text) =>
  [...text.matchAll(/^## Fase (\d+)/gm)].map(([, n]) => Number(n));
const isRow = (line) => /^\|\s*\d+\s*\|/.test(line);
const cellsOf = (line) =>
  line
    .split('|')
    .slice(1, -1)
    .map((cell) => cell.trim());

/** The document path of a row, relative to the repository. */
function docOfRow(roadmap, cells) {
  const link =
    cells[4].match(/\]\(([^)]+)\)/)?.[1] ?? cells[4].replaceAll('`', '');
  return path.normalize(path.join(path.dirname(roadmap), link));
}

export function parseRoadmap(roadmap, text) {
  return text
    .split('\n')
    .filter(isRow)
    .map(cellsOf)
    .filter((cells) => cells.length >= 6)
    .map((cells) => ({
      number: Number(cells[0]),
      name: cells[1].replaceAll('`', ''),
      deps: (cells[3].match(/\d+/g) ?? []).map(Number),
      doc: docOfRow(roadmap, cells),
      status: cells[5],
    }));
}

function loadRoadmap(roadmap) {
  if (!existsSync(roadmap))
    throw new Error(`roadmap não encontrado: ${roadmap}`);
  const rows = parseRoadmap(roadmap, readFileSync(roadmap, 'utf8'));
  if (rows.length === 0) {
    throw new Error(
      'o roadmap não tem linhas. Confira o modelo, com a coluna Status.',
    );
  }
  for (const row of rows) {
    const invalid = row.deps.filter(
      (dep) => dep >= row.number || !rows.some((r) => r.number === dep),
    );
    if (invalid.length > 0) {
      throw new Error(
        `a linha ${row.number} depende de ${invalid.join(', ')}, que não vem antes dela.`,
      );
    }
    if (!existsSync(row.doc))
      throw new Error(`documento não encontrado: ${row.doc}`);
    // The branch is named after the file: the roadmap must show the same name.
    if (row.name !== slugOf(row.doc)) {
      throw new Error(
        `a linha ${row.number} chama "${row.name}", mas o documento é ${path.basename(row.doc)}. Use o nome no arquivo: fases-${row.name}.md.`,
      );
    }
    row.phases = phasesOf(readFileSync(row.doc, 'utf8'));
    if (row.phases.length === 0)
      throw new Error(`o documento não tem fases: ${row.doc}`);
  }
  return rows;
}

const contains = (ref, other) =>
  tryGit('merge-base', '--is-ancestor', other, ref) !== null;

/**
 * The parent of a new branch must hold every dependency not merged yet. Null
 * when no single branch does: the user has to merge first.
 */
function chooseParent(tip, dependencyBranches) {
  return (
    [tip, ...dependencyBranches].find((candidate) =>
      dependencyBranches.every((branch) => contains(candidate, branch)),
    ) ?? null
  );
}

/** Phases of the document committed by the loop and reachable from a ref. */
function committedPhases(ref, doc) {
  const log = tryGit('log', '--format=%at %s', ref, '--') ?? '';
  const commits = new Set(log.split('\n'));
  const ledger = existsSync(LEDGER)
    ? readFileSync(LEDGER, 'utf8')
        .split('\n')
        .map((line) => line.split('\t'))
    : [];
  return (n) =>
    ledger.some(
      ([id, commit]) => id === `${originalOf(doc)}#${n}` && commits.has(commit),
    );
}

/** A squash merge rewrites the commits: merging the branch again adds nothing. */
function isSquashed(branch, base) {
  const merged = tryGit('merge-tree', '--write-tree', base, branch)?.trim();
  return Boolean(merged) && merged === tryGit('rev-parse', `${base}^{tree}`)?.trim();
}

/** Where a feature stands, from Git. The roadmap only decides without a branch. */
export function inspect(row, base) {
  const branch = process.env.RALPH_BRANCH_FORMAT.replaceAll('{feature}', () => slugOf(row.doc));
  const inBase = committedPhases(base, row.doc);
  const merged = { state: 'merged', branch, done: row.phases.length };
  if (row.phases.every(inBase)) return merged;
  if (tryGit('rev-parse', '--verify', '-q', `refs/heads/${branch}`) === null) {
    // Merged with squash and deleted afterwards.
    if (row.status.startsWith('entregue')) return merged;
    return { state: 'pending', branch: null, done: 0 };
  }
  const done = row.phases.filter(committedPhases(branch, row.doc)).length;
  if (done === row.phases.length)
    return isSquashed(branch, base) ? merged : { state: 'delivered', branch, done };
  return { state: done > 0 ? 'partial' : 'pending', branch, done };
}

function describeState(row, info, failed) {
  if (info.state === 'merged') return 'entregue e na base';
  if (info.state === 'delivered') return `entregue em ${info.branch}`;
  const progress = `${info.done}/${row.phases.length} fases`;
  if (failed?.has(row.number)) return `falhou (${progress})`;
  return info.state === 'partial' ? `parcial (${progress})` : 'pendente';
}

function statusTable(roadmap, rows, base, { failed, blocked } = {}) {
  const lines = [`Roadmap ${roadmap}`];
  for (const row of rows) {
    const info = inspect(row, base);
    const state = blocked?.has(row.number)
      ? `bloqueada (depende de ${row.deps.join(', ')})`
      : describeState(row, info, failed);
    lines.push(
      `  ${String(row.number).padStart(2)}  ${row.name.padEnd(28)} ${state}`,
    );
  }
  return lines.join('\n');
}

/** Tasks of the document, per phase: table rows "| 1.1 ... |". */
function tasksPerPhase(text) {
  const tasks = new Map();
  let phase = null;
  for (const line of text.split('\n')) {
    if (line.startsWith('## '))
      phase = Number(line.match(/^## Fase (\d+)/)?.[1]) || null;
    else if (phase && /^\|\s*\d+\.\d+\s/.test(line))
      tasks.set(phase, (tasks.get(phase) ?? 0) + 1);
  }
  return tasks;
}

/** Tasks of the phases already committed on a ref. */
function tasksDone(row, ref) {
  const committed = committedPhases(ref, row.doc);
  return [...row.tasks].reduce(
    (total, [phase, count]) => total + (committed(phase) ? count : 0),
    0,
  );
}

/** Features delivered before this execution are not counted by the panel. */
function createState(roadmap, rows, base) {
  const features = [];
  for (const row of rows) {
    const info = inspect(row, base);
    row.isDelivered = info.state === 'merged' || info.state === 'delivered';
    if (row.isDelivered) continue;
    row.tasks = tasksPerPhase(readFileSync(row.doc, 'utf8'));
    features.push({
      name: row.name,
      doc: row.doc,
      status: 'waiting',
      total: [...row.tasks.values()].reduce((sum, count) => sum + count, 0),
      done: info.branch ? tasksDone(row, info.branch) : 0,
    });
  }
  return { startedAt: Date.now() / 1000, features };
}

/** Git knows what was delivered: without the database the roadmap goes on. */
function tryToSave(action) {
  try {
    action();
  } catch (error) {
    console.error(`[roadmap] aviso: o banco não registrou esta etapa: ${error.message}`);
  }
}

/** The unfinished work must not mix with the next feature. The next run resumes it. */
function putAway(row, runId) {
  if (!isDirty()) return;
  const phase = row.phases.find((n) => !committedPhases('HEAD', row.doc)(n));
  try {
    collect(runId, originalOf(row.doc), phase);
    console.log(`[roadmap] ${row.name}: trabalho incompleto guardado. A próxima execução continua dele.`);
  } catch {
    // It broke a rule, or the database failed: kept, but not resumed.
    const ref = `refs/torvik/${row.name}/parado-${Date.now()}`;
    clean(saveWork(ref));
    console.log(`[roadmap] ${row.name}: trabalho incompleto guardado em ${ref}, sem retomada automática.`);
  }
}

/** A run that was killed, or a document run on its own, leaves its files behind. */
function collectLeftovers(rows, runId) {
  stopOrphanAgent();
  if (!isDirty()) return;
  const doc = tryGit('config', '--get', `branch.${git('branch', '--show-current').trim()}.ralphDoc`)?.trim();
  const row = rows.find((item) => originalOf(item.doc) === doc);
  const phase = row?.phases.find((n) => !committedPhases('HEAD', row.doc)(n));
  if (!phase || process.env.RALPH_RESTART === '1')
    throw new Error('há mudanças não commitadas. Commite, guarde ou descarte antes.');
  collect(runId, doc, phase);
}

const planOf = (rows) =>
  rows.map(({ doc, name, number, deps, isDelivered }) => ({
    doc: originalOf(doc),
    name,
    position: number,
    deps,
    status: isDelivered ? 'done' : 'waiting',
  }));

function runRoadmap(roadmap, extraArgs, runId) {
  const base = process.env.RALPH_BASE_BRANCH;
  isolate(loadConfig());
  const rows = loadRoadmap(roadmap);
  collectLeftovers(rows, runId);
  const delivered = new Set();
  const failed = new Set();
  const blocked = new Set();
  const unmerged = new Map();
  const budgetId = `roadmap-${Date.now()}`;
  let tip = base;
  let stopped = false;

  mkdirSync('.ralph', { recursive: true });
  const state = createState(roadmap, rows, base);
  const saveState = (row, changes) => {
    const feature = state.features.find(({ doc }) => doc === row.doc);
    if (feature) Object.assign(feature, changes);
    writeFileSync(STATE, JSON.stringify(state));
    if (changes.status) tryToSave(() => saveFeatureStatus(runId, originalOf(row.doc), changes.status));
  };
  tryToSave(() => savePlan(runId, planOf(rows)));
  writeFileSync(STATE, JSON.stringify(state));
  for (const row of rows) {
    const info = inspect(row, base);
    if (info.state === 'merged' || info.state === 'delivered') {
      delivered.add(row.number);
      if (info.state === 'delivered') {
        tip = info.branch;
        unmerged.set(row.number, info.branch);
      }
      console.log(`[roadmap] ${row.name}: já entregue, pulando.`);
      continue;
    }
    if (row.deps.some((dep) => !delivered.has(dep))) {
      blocked.add(row.number);
      saveState(row, { status: 'blocked' });
      console.log(
        `[roadmap] ${row.name}: bloqueada, depende de ${row.deps.join(', ')}.`,
      );
      continue;
    }

    // A resumed branch keeps the parent it was created from.
    const parent =
      (info.branch &&
        tryGit(
          'config',
          '--get',
          `branch.${info.branch}.ralphBase`,
        )?.trim()) ||
      chooseParent(
        tip,
        row.deps.map((dep) => unmerged.get(dep)).filter(Boolean),
      );
    if (!parent) {
      blocked.add(row.number);
      saveState(row, { status: 'blocked' });
      console.log(
        `[roadmap] ${row.name}: faça o merge das dependências antes.`,
      );
      continue;
    }
    console.log(
      `[roadmap] ${row.number}/${rows.length} ${row.name}: a partir de ${parent}.`,
    );
    saveState(row, { status: 'running', startedAt: Date.now() / 1000 });
    const result = spawnSync('bash', [LOOP, row.doc, ...extraArgs], {
      stdio: 'inherit',
      env: {
        ...process.env,
        RALPH_IN_ROADMAP: '1',
        TORVIK_RUN_ID: String(runId),
        RALPH_BASE_BRANCH: parent,
        RALPH_BRANCH: 'base',
        RALPH_ROADMAP: roadmap,
        RALPH_BUDGET_ID: budgetId,
        RALPH_ROADMAP_STATE: STATE,
      },
    });

    saveState(row, {
      status: result.status === 0 ? 'done' : 'failed',
      done: tasksDone(row, git('branch', '--show-current').trim()),
      endedAt: Date.now() / 1000,
    });
    if (result.status === 0) {
      delivered.add(row.number);
      tip = git('branch', '--show-current').trim();
      unmerged.set(row.number, tip);
      continue;
    }
    failed.add(row.number);
    putAway(row, runId);
    if (result.status === FATAL || result.signal) {
      stopped = true;
      break;
    }
  }

  console.log(`\n${statusTable(roadmap, rows, base, { failed, blocked })}`);
  if (stopped)
    console.log(
      '[roadmap] Execução interrompida. Rode de novo para continuar.',
    );
  return failed.size > 0 || blocked.size > 0 ? 1 : 0;
}

/** `vik` registers the run before calling this script. */
function runRegistered(roadmap, extraArgs) {
  const runId = Number(process.env.TORVIK_RUN_ID) || claimRun(process.cwd(), roadmap, process.pid);
  let end = ['failure', 'O roadmap parou com um erro.'];
  try {
    const code = runRoadmap(roadmap, extraArgs, runId);
    end = code === 0 ? ['success', 'Roadmap concluído.'] : ['failure', 'O roadmap terminou com pendências.'];
    return code;
  } catch (error) {
    end = ['failure', error.message];
    throw error;
  } finally {
    tryToSave(() => endRun(runId, ...end));
  }
}

// --- records written by the loop ----------------------------------------------

/** Sets the "Status:" line right below a heading, replacing the previous one. */
function setStatus(lines, heading, value) {
  const start = lines.findIndex((line) => heading.test(line));
  if (start === -1) return;
  for (
    let i = start + 1;
    i < lines.length && !lines[i].startsWith('## ');
    i += 1
  ) {
    if (lines[i].startsWith('Status: ')) {
      lines.splice(i - 1, 2);
      break;
    }
  }
  lines.splice(start + 1, 0, '', `Status: ${value}`);
}

function updateDocument(doc, { phase, done, total, date }) {
  const lines = readFileSync(doc, 'utf8').split('\n');
  setStatus(
    lines,
    new RegExp(`^## Fase ${phase}(\\D|$)`),
    `entregue em ${date}`,
  );
  setStatus(
    lines,
    /^# /,
    done === total
      ? `entregue em ${date}`
      : `em andamento (${done}/${total} fases)`,
  );
  writeFileSync(doc, lines.join('\n'));
}

/** Moves the document of a delivered feature, keeping its relative links. */
function archive(doc, target) {
  const text = readFileSync(doc, 'utf8').replace(
    /\]\((?![a-z]+:|#|\/)([^)]+)\)/g,
    (_, link) =>
      `](${path.relative(path.dirname(target), path.join(path.dirname(doc), link))})`,
  );
  mkdirSync(path.dirname(target), { recursive: true });
  renameSync(doc, target);
  writeFileSync(target, text);
}

function updateRoadmap(roadmap, doc, status, movedTo) {
  if (!existsSync(roadmap)) return;
  const lines = readFileSync(roadmap, 'utf8').split('\n');
  const updated = lines.map((line) => {
    if (!isRow(line)) return line;
    const cells = cellsOf(line);
    if (cells.length < 6 || docOfRow(roadmap, cells) !== doc) return line;
    const link = movedTo
      ? `[fases.md](${path.relative(path.dirname(roadmap), movedTo)})`
      : cells[4];
    return `| ${[...cells.slice(0, 4), link, status].join(' | ')} |`;
  });
  writeFileSync(roadmap, updated.join('\n'));
}

/** One file per feature with what each phase delivered. */
function writeDelivery(
  file,
  { doc, phase, done, total, date, branch, report, cost },
) {
  const previous = existsSync(file) ? readFileSync(file, 'utf8') : '';
  const sections = new Map(
    previous
      .split(/^(?=## )/m)
      .filter((section) => /^## Fase \d+/.test(section))
      .map((section) => [
        Number(section.match(/^## Fase (\d+)/)[1]),
        section.trim(),
      ]),
  );
  const title = readFileSync(doc, 'utf8').match(
    new RegExp(`^## Fase ${phase}\\b.*$`, 'm'),
  )?.[0];
  sections.set(phase, `${title ?? `## Fase ${phase}`}\n\n${report.trim()}`);

  const lines = [
    `# Entrega: ${slugOf(doc)}`,
    '',
    `Status: ${done === total ? `entregue em ${date}` : `em andamento (${done}/${total} fases)`}`,
    `Branch: ${branch}`,
    `Documento: ${path.relative(path.dirname(file), doc)}`,
    '',
    ...[...sections.keys()]
      .sort((a, b) => a - b)
      .flatMap((n) => [sections.get(n), '']),
  ];
  if (cost) lines.push('## Custo', '', '```', cost.trim(), '```', '');
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, lines.join('\n'));
}

function record(args) {
  const option = (name) => args[args.indexOf(`--${name}`) + 1];
  const doc = option('doc');
  const roadmap = option('roadmap');
  const entry = {
    doc,
    phase: Number(option('phase')),
    done: Number(option('done')),
    total: Number(option('total')),
    branch: option('branch'),
    report: readFileSync(option('report'), 'utf8').replace(
      /^RALPH-TASK.*$/gm,
      '',
    ),
    cost: args.includes('--cost') ? option('cost') : '',
    date: new Date().toLocaleDateString('sv-SE'),
  };
  const directory = path.dirname(existsSync(roadmap) ? roadmap : doc);
  const folder = path.join(directory, 'entregas', slugOf(doc));
  const delivery = path.join(folder, 'resultado.md');
  // Only fases-<name>.md: the loop rebuilds that path from the archive.
  const archived =
    entry.done === entry.total && path.basename(doc).startsWith('fases-')
      ? path.join(folder, 'fases.md')
      : null;

  updateDocument(doc, entry);
  if (archived) archive(doc, archived);
  writeDelivery(delivery, { ...entry, doc: archived ?? doc });
  updateRoadmap(
    roadmap,
    doc,
    entry.done === entry.total
      ? `entregue em ${entry.date} · [resumo](${path.relative(path.dirname(roadmap), delivery)})`
      : `em andamento (${entry.done}/${entry.total})`,
    archived,
  );
}

// --- command line ---------------------------------------------------------------

function main([command, ...args]) {
  if (command === 'record') {
    record(args);
    return 0;
  }
  applyConfig();
  const roadmap = args.find((arg) => !arg.startsWith('-')) ?? process.env.RALPH_ROADMAP;
  const relative = path.relative(process.cwd(), path.resolve(roadmap));
  if (command === 'status') {
    console.log(
      statusTable(
        relative,
        loadRoadmap(relative),
        process.env.RALPH_BASE_BRANCH,
      ),
    );
    return 0;
  }
  if (command === 'run') {
    return runRegistered(
      relative,
      args.filter((arg) => arg === '--pr'),
    );
  }
  console.log('Uso: roadmap.mjs <run|status> [roadmap.md] [--pr]');
  return 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  // Ctrl+C reaches loop.sh too: wait for it, so the summary is still printed.
  process.on('SIGINT', () => {});
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(`[roadmap] PAROU: ${error.message}`);
    process.exitCode = 1;
  }
}
