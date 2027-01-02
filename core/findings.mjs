// What was found out about the project, as the summary of `tvk init` shows it.
import { architecturesOf } from './architectures.mjs';
import { PRESETS } from './config-questions.mjs';

const MAX_FIELDS = 4;
const list = new Intl.ListFormat('pt-BR');
const labelIn = (options, value) => options.find(([name]) => name === value)?.[1];

function describePersonalData({ personalFields }) {
  const others = personalFields.length - MAX_FIELDS;
  return `sim (${personalFields.slice(0, MAX_FIELDS).join(', ')}${others > 0 ? ` e mais ${others}` : ''})`;
}

/** [key in `sources`, its value, how its source is told] */
const FINDINGS = [
  ['name', ({ name }) => name],
  ['preset', ({ preset }) => labelIn(PRESETS, preset)],
  ['architecture', ({ architecture, preset }) => labelIn(architecturesOf(preset), architecture)],
  ['personalData', describePersonalData],
  ['checks', ({ checks }) => checks.map(({ name }) => name).join(', ')],
  ['setup', ({ setup }) => setup.join(', ')],
  // Its own path says where it was found.
  ['roadmap', ({ roadmap }) => roadmap, () => ''],
  ['base', ({ base }) => base],
  ['databaseVariables', ({ databaseVariables }) => databaseVariables.join(', ')],
];

const sourceText = (source) => `, pelo ${list.format(source)}`;

/** What was found and where, such as "NestJS, pelo package.json". */
export function describeFinding(detected, finding) {
  const [key, valueOf, describeSource = sourceText] = FINDINGS.find(([name]) => name === finding);
  return `${valueOf(detected)}${describeSource(detected.sources[key])}`;
}
