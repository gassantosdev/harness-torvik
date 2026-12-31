// Before a run goes to the background: shows what depends on the user, while
// there is still somebody to answer.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { diagnose } from './doctor.mjs';
import { LEFT_OUT_VARIABLE } from './left-out.mjs';
import { printFindings } from './pending.mjs';
import { ALREADY_RUNNING, findRun } from './runs.mjs';
import { Cancelled, isYes, isYesNo, openTerminal } from './terminal.mjs';

/** What the user already checked: one code per item, never its text. */
const CONFIRMED_FILE = '.ralph/confirmed.json';
const codeOf = ({ message }) => createHash('sha256').update(message).digest('hex');
const only = (findings, level) => findings.filter((finding) => finding.level === level);

function readConfirmed(root) {
  try {
    return JSON.parse(readFileSync(path.join(root, CONFIRMED_FILE), 'utf8'));
  } catch {
    // Missing or damaged: asking again is enough.
    return [];
  }
}

function saveConfirmed(root, codes) {
  mkdirSync(path.join(root, '.ralph'), { recursive: true });
  writeFileSync(path.join(root, CONFIRMED_FILE), JSON.stringify(codes));
}

/** What is new to the user. The confirmed items only come back with a new one. */
function readPending(root, document, options) {
  const findings = diagnose(root, { ...options, document }).filter(({ level }) => level !== 'note');
  const codes = only(findings, 'check').map(codeOf);
  const confirmed = readConfirmed(root);
  const isConfirmed = codes.every((code) => confirmed.includes(code));
  // An item that was solved and comes back is a new one.
  if (isConfirmed && codes.length < confirmed.length && existsSync(path.join(root, CONFIRMED_FILE))) saveConfirmed(root, codes);
  return { codes, findings: isConfirmed ? findings.filter(({ level }) => level !== 'check') : findings };
}

const titlesOf = (features) => [...new Set(features.flatMap(({ titles }) => titles))].join(', ');

function refuseToStart(findings) {
  if (only(findings, 'blocker').length > 0) throw new Error('A execução não começou. Resolva o que está em ⛔ e rode de novo.');
  const canRun = only(findings, 'feature').every(({ leavesOthers }) => leavesOthers);
  if (!canRun && !isInteractive()) throw new Error('Não há o que rodar antes da sua aprovação. A execução não começou.');
}

/** Somebody has to see the question and be able to answer it. */
const isInteractive = () => Boolean(process.stdin.isTTY && process.stdout.isTTY);

async function chooseFeatures(ask, features) {
  const options = [
    ['again', 'Conferir de novo, depois de aprovar'],
    ...(features[0].leavesOthers ? [['without', `Rodar sem ${titlesOf(features)}`]] : []),
    ['cancel', 'Cancelar'],
  ];
  options.forEach(([, label], index) => console.log(`  ${index + 1}) ${label}`));
  const answer = await ask('Escolha', '1', (text) => options[text - 1] !== undefined || `Responda de 1 a ${options.length}.`);
  return options[answer - 1][0];
}

function cancel() {
  throw new Cancelled('Cancelado. Nada foi executado.');
}

/** Returns the features to leave out. */
async function askUser(root, document, options) {
  let terminal = null;
  try {
    for (;;) {
      const { codes, findings } = readPending(root, document, options);
      printFindings(findings);
      refuseToStart(findings);
      if (findings.length === 0) return [];
      terminal ??= openTerminal();
      const features = only(findings, 'feature');
      const choice = features.length > 0 ? await chooseFeatures(terminal.ask, features) : 'without';
      console.log('');
      if (choice === 'cancel') cancel();
      if (choice === 'again') continue;
      if (only(findings, 'check').length > 0) {
        if (!isYes(await terminal.ask('Já conferiu? Se sim, não pergunto de novo enquanto a lista não mudar (s/n)', 'n', isYesNo))) cancel();
        saveConfirmed(root, codes);
      }
      return features;
    }
  } finally {
    terminal?.close();
  }
}

function report(root, document, options) {
  const { findings } = readPending(root, document, options);
  printFindings(findings);
  refuseToStart(findings);
  const features = only(findings, 'feature');
  if (features.length > 0) console.log(`Sem terminal para perguntar: rodando sem ${titlesOf(features)}.`);
  return features;
}

/** The options of the run, after the user settled what was pending. Throws when it must not start. */
export async function settlePending(root, document, options) {
  if (findRun(root)?.isRunning) throw new Error(ALREADY_RUNNING);
  // The documents and Git are read from the root, and the command may come from any folder.
  process.chdir(root);
  const features = isInteractive() ? await askUser(root, document, options) : report(root, document, options);
  if (features.length === 0) return options;
  return { ...options, env: { ...options.env, [LEFT_OUT_VARIABLE]: JSON.stringify(features.map(({ name }) => name)) } };
}
