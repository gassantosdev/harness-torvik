// Reads a roadmap and finds out, from Git, where each feature stands.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { isApproved, originalOf, parsePhases, slugOf, titleOf } from './document.mjs';

/** Phases committed by the loop, written by loop.sh. */
const LEDGER = '.ralph/phases.tsv';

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

const phasesOf = (text) =>
  [...text.matchAll(/^## Fase (\d+)/gm)].map(([, n]) => Number(n));
export const isRow = (line) => /^\|\s*\d+\s*\|/.test(line);
export const cellsOf = (line) =>
  line
    .split('|')
    .slice(1, -1)
    .map((cell) => cell.trim());

/** The document path of a row, relative to the repository. */
export function docOfRow(roadmap, cells) {
  const link =
    cells[4].match(/\]\(([^)]+)\)/)?.[1] ?? cells[4].replaceAll('`', '');
  return path.normalize(path.join(path.dirname(roadmap), link));
}

/** The rows before the first "### Pacote N" form a package too, with no number. */
export function parseRoadmap(roadmap, text) {
  const rows = [];
  let pack = null;
  for (const line of text.split('\n')) {
    const heading = line.match(/^### Pacote (\d+)/);
    if (heading) pack = Number(heading[1]);
    const cells = isRow(line) ? cellsOf(line) : [];
    if (cells.length < 6) continue;
    rows.push({
      number: Number(cells[0]),
      name: cells[1].replaceAll('`', ''),
      deps: (cells[3].match(/\d+/g) ?? []).map(Number),
      doc: docOfRow(roadmap, cells),
      status: cells[5],
      pack,
    });
  }
  return rows;
}

/** Names of every feature of the packages with something to deliver, or of the last package. */
export function namesInView(rows, isDelivered) {
  const open = new Set(rows.filter((row) => !isDelivered(row)).map(({ pack }) => pack));
  if (open.size === 0) open.add(rows.at(-1).pack);
  return rows.filter(({ pack }) => open.has(pack)).map(({ name }) => name);
}

export function loadRoadmap(roadmap) {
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
    row.title = titleOf(row.doc);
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
export function chooseParent(tip, dependencyBranches) {
  return (
    [tip, ...dependencyBranches].find((candidate) =>
      dependencyBranches.every((branch) => contains(candidate, branch)),
    ) ?? null
  );
}

/** Phases of the document committed by the loop and reachable from a ref. */
export function committedPhases(ref, doc) {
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
export function inspect(row, base, format = process.env.RALPH_BRANCH_FORMAT) {
  const branch = format.replaceAll('{feature}', () => slugOf(row.doc));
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

const isDelivered = ({ state }) => state === 'merged' || state === 'delivered';

/** Every feature, the ones already delivered too, as Git knows them. */
export const planOf = (rows, base) =>
  rows.map((row) => {
    const info = inspect(row, base);
    const isDone = isDelivered(info);
    const isCommitted = info.branch ? committedPhases(info.branch, row.doc) : () => false;
    return {
      doc: originalOf(row.doc),
      name: row.name,
      position: row.number,
      deps: row.deps,
      status: isDone ? 'done' : 'waiting',
      phases: parsePhases(readFileSync(row.doc, 'utf8')).map((phase) => ({
        ...phase,
        isDone: isDone || isCommitted(phase.n),
      })),
    };
  });

function describeState(row, info, isFailed) {
  if (info.state === 'merged') return 'entregue e na base';
  if (info.state === 'delivered') return `entregue em ${info.branch}`;
  const progress = `${info.done}/${row.phases.length} fases`;
  if (isFailed) return `falhou (${progress})`;
  if (info.state === 'partial') return `parcial (${progress})`;
  return isApproved(readFileSync(row.doc, 'utf8')) ? 'pendente' : 'aguardando aprovação';
}

/** `shown` are the names to list. Without it, the packages with something to deliver. */
export function statusTable(roadmap, rows, base, { failed = [], blocked = [], shown = null } = {}) {
  const lines = [`Roadmap ${roadmap}`];
  const infos = new Map(rows.map((row) => [row, inspect(row, base)]));
  const names = new Set(shown ?? namesInView(rows, (row) => isDelivered(infos.get(row))));
  const visible = rows.filter(({ name }) => names.has(name));
  const width = Math.max(28, ...visible.map(({ title }) => title.length));
  for (const row of visible) {
    const info = infos.get(row);
    const state = blocked.includes(row.name)
      ? `bloqueada (depende de ${row.deps.join(', ')})`
      : describeState(row, info, failed.includes(row.name));
    lines.push(
      `  ${String(row.number).padStart(2)}  ${row.title.padEnd(width)} ${state}`,
    );
  }
  const hidden = rows.length - visible.length;
  if (hidden > 0) lines.push(`  Já entregues em outros pacotes: ${hidden}. Veja com \`tvk status --all\`.`);
  return lines.join('\n');
}
