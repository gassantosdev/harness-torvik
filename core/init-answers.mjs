// The answers of `tvk init`: what was read, what the user answered and what
// is a default, in a summary where each one can be corrected.
import { randomUUID } from 'node:crypto';

import { architecturesOf } from './architectures.mjs';
import { askQuestion, PRESETS, QUESTIONS, showValue, suggestionOf, withValue } from './config-questions.mjs';
import { CONFIG_FILE } from './config.mjs';
import { describeFinding } from './findings.mjs';
import { Cancelled, isYes, isYesNo } from './terminal.mjs';

const FOUND = 'Descobri';
const ANSWERED = 'Você respondeu';
const DEFAULT = 'Padrão';

const byField = (field) => QUESTIONS.find(({ where }) => where.join('.') === field);

/** Null is a doubt: it is never supposed. The name is only a guess from the folder. */
const isAsked = ({ isAlwaysAsked = false }, suggestion, isFull) => isFull || isAlwaysAsked || suggestion === null;

const hasValue = (suggestion) => suggestion !== undefined && !(Array.isArray(suggestion) && suggestion.length === 0);

/** Asks what the reading did not answer. `groups` tells where each answer came from. */
export async function askAll(ask, detected, isFull) {
  let config = { version: 1, projectId: randomUUID().slice(0, 8), checks: [] };
  const groups = new Map();
  for (const question of QUESTIONS) {
    const [field] = question.where;
    const suggestion = suggestionOf(question, detected, config);
    // The commands of an empty project do not exist yet.
    const isTooEarly = detected.isEmpty && ['checks', 'setup'].includes(field);
    if (!isTooEarly && isAsked(question, suggestion, isFull)) {
      // An empty list there means "not answered yet".
      const from = field === 'checks' ? { ...config, checks: undefined } : config;
      config = await askQuestion(ask, question, from, detected, suggestion);
      groups.set(question, ANSWERED);
    } else if (hasValue(suggestion)) {
      config = withValue(config, question.where, suggestion);
      groups.set(question, FOUND);
    } else groups.set(question, DEFAULT);
  }
  return { config, groups };
}

/** The numbers are the ones of `tvk config`, and do not change after a correction. */
function printSummary({ config, groups }, detected) {
  console.log(`\nVai para o ${CONFIG_FILE}:`);
  for (const group of [FOUND, ANSWERED, DEFAULT]) {
    const questions = QUESTIONS.filter((question) => groups.get(question) === group);
    if (questions.length > 0) console.log(`\n${group}`);
    for (const question of questions) {
      const value = group === FOUND ? describeFinding(detected, question.finding) : showValue(question, config);
      console.log(`${String(QUESTIONS.indexOf(question) + 1).padStart(4)}) ${question.name.padEnd(24)} ${value}`);
    }
  }
}

const isFromAnotherType = ({ architecture, preset }) =>
  Boolean(architecture) && !architecture.endsWith('.md') && !architecturesOf(preset).some(([name]) => name === architecture);

async function correct(ask, question, { config, groups }, detected) {
  const answer = async (current, asked) => askQuestion(ask, asked, current, detected, suggestionOf(asked, detected, current));
  const changed = await answer(config, question);
  const answered = new Map(groups).set(question, ANSWERED);
  if (question !== byField('preset') || !isFromAnotherType(changed)) return { config: changed, groups: answered };

  const architecture = byField('architecture');
  if (architecturesOf(changed.preset).length === 0)
    return { config: { ...changed, architecture: undefined }, groups: answered.set(architecture, DEFAULT) };

  const [, type] = PRESETS.find(([preset]) => preset === changed.preset);
  console.log(`\nA arquitetura escolhida não é de ${type}. Escolha outra:`);
  return {
    config: await answer({ ...changed, architecture: undefined }, architecture),
    groups: answered.set(architecture, ANSWERED),
  };
}

/** Shows the summary until the user accepts it. `notice` goes before the question. */
export async function confirmAnswers(ask, answers, detected, notice) {
  let current = answers;
  for (;;) {
    printSummary(current, detected);
    if (notice) console.log(`\n${notice}`);
    const reply = await ask('\nGravar? (s/n, ou o número do item a corrigir)', 's', (text) => {
      const isItem = /^\d+$/.test(text) && QUESTIONS[text - 1] !== undefined;
      return isItem || isYesNo(text) === true || `Responda s, n ou um número de 1 a ${QUESTIONS.length}.`;
    });
    if (/^\d+$/.test(reply)) current = await correct(ask, QUESTIONS[reply - 1], current, detected);
    else if (isYes(reply)) return current.config;
    else throw new Cancelled('Cancelado.');
  }
}
