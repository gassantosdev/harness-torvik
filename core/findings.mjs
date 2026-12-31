// What was found out about the project, as `tvk init` shows it.
import { architecturesOf } from './architectures.mjs';
import { PRESETS } from './config-questions.mjs';

const MAX_FIELDS = 4;
const list = new Intl.ListFormat('pt-BR');
const labelIn = (options, value) => options.find(([name]) => name === value)?.[1];

function describePersonalData({ personalFields }) {
  const others = personalFields.length - MAX_FIELDS;
  return `sim (${personalFields.slice(0, MAX_FIELDS).join(', ')}${others > 0 ? ` e mais ${others}` : ''})`;
}

/** [key in `sources`, what the user reads, its value] */
const FINDINGS = [
  ['name', 'Nome do projeto', ({ name }) => name],
  ['preset', 'Tipo do projeto', ({ preset }) => labelIn(PRESETS, preset)],
  ['architecture', 'Arquitetura', ({ architecture, preset }) => labelIn(architecturesOf(preset), architecture)],
  ['personalData', 'Dados pessoais', describePersonalData],
  ['checks', 'Checagens', ({ checks }) => checks.map(({ name }) => name).join(', ')],
  ['setup', 'Preparação', ({ setup }) => setup.join(', ')],
  // Its own path says where it was found.
  ['roadmap', 'Roadmap', ({ roadmap }) => roadmap, () => ''],
  ['base', 'Branch base', ({ base }) => base],
  ['databaseVariables', 'Variáveis locais', ({ databaseVariables }) => databaseVariables.join(', ')],
  ['skills', 'Skills do projeto', ({ skills }) => skills.join(', ')],
];
/** The ones that are never supposed. */
const NEEDED = ['preset', 'architecture', 'personalData'];

const sourceText = (source) => `, pelo ${list.format(source)}`;

/** What was found and where, such as "NestJS, pelo package.json". */
export function describeFinding(detected, finding) {
  const [key, , valueOf, describeSource = sourceText] = FINDINGS.find(([name]) => name === finding);
  return `${valueOf(detected)}${describeSource(detected.sources[key])}`;
}

export function describeFindings(detected) {
  const { sources, unreadable, isEmpty } = detected;
  const isFound = ([key]) => sources[key].length > 0;
  const missing = FINDINGS.filter((finding) => NEEDED.includes(finding[0]) && !isFound(finding));
  return [
    'O que descobri lendo o projeto:',
    ...FINDINGS.filter(isFound).map(([key, label]) => `  ${label.padEnd(24)} ${describeFinding(detected, key)}`),
    ...(missing.length > 0 && !isEmpty ? [`Não identifiquei: ${missing.map(([, label]) => label.toLowerCase()).join(', ')}.`] : []),
    ...(unreadable.length > 0 ? [`Não consegui ler: ${unreadable.join(', ')}.`] : []),
  ];
}
