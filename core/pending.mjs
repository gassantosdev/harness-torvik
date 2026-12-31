// What depends on the user before a run. The doctor puts it together with the
// rest, and `tvk run`, the menu, `tvk doctor` and `tvk init` show the same list.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { isApproved, isRoadmap, parsePhases, slugOf, titleOf } from './document.mjs';
import { findBlank } from './local-env.mjs';
import { clean } from './messages.mjs';
import { committedPhases, inspect, loadRoadmap } from './roadmap-index.mjs';

export const blocker = (message) => ({ level: 'blocker', message });
export const toCheck = (message) => ({ level: 'check', message });
export const note = (message) => ({ level: 'note', message });

/** In the order of the screen. Notes are only for the doctor. */
const GROUPS = [
  ['blocker', '⛔ Impede a execução'],
  ['feature', '⚠️  Impede só uma parte'],
  ['check', 'ℹ️  Para conferir'],
  ['note', 'Observações'],
];
const ANSWER_LIMIT_S = 5;
const NO_ANSWER = [124, 137];
const EXAMPLE = '.env.example';

export function printFindings(findings) {
  for (const [level, title] of GROUPS) {
    const messages = findings.filter((finding) => finding.level === level).map(({ message }) => `  ${message}`);
    if (messages.length > 0) console.log([title, ...messages, ''].join('\n'));
  }
}

/** `timeout` also ends what the command started, which would keep the output open. */
function consult(command, args, root) {
  const { status, stderr } = spawnSync('timeout', ['--kill-after=1', String(ANSWER_LIMIT_S), command, ...args], {
    cwd: root,
    stdio: ['ignore', 'ignore', 'pipe'],
    encoding: 'utf8',
    env: { ...process.env, GH_PROMPT_DISABLED: '1' },
  });
  return { isOk: status === 0, hasAnswer: status !== null && !NO_ANSWER.includes(status), status, stderr: stderr ?? '' };
}

export const usesDocker = ({ setup }) => setup.some((command) => /\bdocker\b/.test(command));

export function checkGithub({ root, config, hasTool }) {
  if (!config.git.openPr || !hasTool('gh')) return [];
  // The one request that any token may do. Without a login, gh does not even try: exit 4.
  const { isOk, status, stderr } = consult('gh', ['api', 'rate_limit'], root);
  if (isOk) return [];
  if (status === 4 || stderr.includes('HTTP 401'))
    return [blocker('O GitHub está sem login, e a execução abre PR. Entre com `gh auth login`.')];
  return [toCheck('Não consegui conferir o login no GitHub, e a execução abre PR. Confira com `gh auth status`.')];
}

export function checkDocker({ root, config, hasTool }) {
  if (!usesDocker(config) || !hasTool('docker')) return [];
  const { isOk, hasAnswer } = consult('docker', ['info'], root);
  if (isOk) return [];
  if (hasAnswer) return [blocker('O Docker não está rodando, e a preparação do projeto usa. Inicie o Docker e confira com `docker info`.')];
  return [toCheck('O Docker não respondeu, e a preparação do projeto usa. Confira com `docker info`.')];
}

/** Only the names: a value never leaves the file. */
export function checkExample({ root }) {
  const file = path.join(root, EXAMPLE);
  if (!existsSync(file)) return [];
  const names = [...readFileSync(file, 'utf8').matchAll(/^[ \t]*(?:export[ \t]+)?([A-Za-z_]\w*)[ \t]*=/gm)].map(([, name]) => name);
  return findBlank([...new Set(names)], root, process.env).map((name) =>
    toCheck(`${name} está no ${EXAMPLE}, mas sem valor. Se o projeto precisa dela, preencha no .env.`),
  );
}

/** A date has fewer digits than a phone number. */
const hidePhones = (text) =>
  text.replace(/\+?\(?\d[\d\s().-]{8,}\d/g, (match) => (match.replace(/\D/g, '').length >= 10 ? '[oculto]' : match));

/** The items of "Antes de começar" that are still open. */
export function readBeforeStarting(text) {
  const section = text.split(/^## /m).find((part) => /^Antes de começar\s*$/im.test(part.split('\n')[0]));
  if (!section) return [];
  const items = [];
  let isOpen = false;
  for (const line of section.split('\n').slice(1)) {
    const [, item] = line.match(/^\s*(?:[-*+]|\d+[.)])\s+(.*)$/) ?? [];
    if (item !== undefined) items.push(item);
    else if (line.trim() && isOpen) items[items.length - 1] += ` ${line.trim()}`;
    else if (line.trim()) items.push(line.trim());
    isOpen = line.trim() !== '';
  }
  return items
    .filter((item) => !/^\[x\]/i.test(item) && !/^(nada|nenhuma?)[.!]?$/i.test(item.trim()))
    .map((item) => hidePhones(clean(item.replace(/^\[ \]\s*/, ''))));
}

const phasesOf = (document) => parsePhases(readFileSync(document, 'utf8')).map(({ n }) => n);

/** The features that will run: the ones of the roadmap, or a document on its own. */
function readRows(document) {
  if (isRoadmap(document)) return loadRoadmap(document);
  const phases = phasesOf(document);
  // It may run in the branch that is open.
  if (phases.every(committedPhases('HEAD', document))) return [];
  return [{ number: 1, name: slugOf(document), title: titleOf(document), doc: document, deps: [], status: '', phases }];
}

/** The drafts not delivered yet, each one with what cannot run without it. */
function findUnapproved(rows, { base, branch }) {
  const isDelivered = (row) => ['merged', 'delivered'].includes(inspect(row, base, branch).state);
  const drafts = rows.filter((row) => !isApproved(readFileSync(row.doc, 'utf8')) && !isDelivered(row));
  if (drafts.length === 0) return [];
  const lost = new Set(drafts.map(({ number }) => number));
  // A row only depends on the ones before it.
  const dependentsOf = (draft) => {
    const without = new Set([draft.number]);
    const dependents = rows.filter((row) => row.deps.some((dep) => without.has(dep)) && !isDelivered(row) && without.add(row.number));
    dependents.forEach(({ number }) => lost.add(number));
    return dependents.map(({ title }) => title);
  };
  const found = drafts.map((row) => ({ row, dependents: dependentsOf(row) }));
  const leavesOthers = rows.some((row) => !lost.has(row.number) && !isDelivered(row));
  return found.map((item) => ({ ...item, leavesOthers }));
}

export function checkDocuments({ config, document }) {
  if (!isRoadmap(document) && (!existsSync(document) || phasesOf(document).length === 0))
    return [note(`Ainda não há roadmap em ${document}. Use \`tvk refine\`.`)];
  try {
    const drafts = findUnapproved(readRows(document), config.git).map(({ row, dependents, leavesOthers }) => ({
      level: 'feature',
      message: [
        `${row.title}: falta a sua aprovação. Escreva "**Status:** aprovada" no topo de ${row.doc}.`,
        ...(dependents.length > 0 ? [`Sem ela, também não roda: ${dependents.join(', ')}.`] : []),
      ].join(' '),
      ...{ name: row.name, titles: [row.title, ...dependents], leavesOthers },
    }));
    const items = isRoadmap(document) ? readBeforeStarting(readFileSync(document, 'utf8')) : [];
    return [...drafts, ...items.map((item) => toCheck(`Antes de começar: ${item}`))];
  } catch (problem) {
    if (problem.path) throw problem;
    return [blocker(`Roadmap: ${problem.message}`)];
  }
}
