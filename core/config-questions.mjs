// The questions about torvik.config.json. `tvk init` asks them in order and
// `tvk config` changes one at a time.
import { architecturesOf } from './architectures.mjs';
import { EFFORTS } from './config-schema.mjs';
import { DEFAULTS, readErrors } from './config.mjs';
import { PROVIDERS } from './providers/index.mjs';
import { explain } from './question-help.mjs';
import { isYes, isYesNo } from './terminal.mjs';

const NONE = '-';
const EFFORT_OPTIONS = [[null, 'Padrão do modelo'], ...EFFORTS.map((name) => [name, name])];
const list = new Intl.ListFormat('pt-BR');
export const PRESETS = [
  ['nestjs', 'NestJS'],
  ['nextjs', 'Next.js'],
  ['vite', 'React com Vite'],
  ['other', 'Outro'],
];
/** Without a known type, there is no base to create in an empty folder. */
const presetsFor = (_, { isEmpty } = {}) => PRESETS.filter(([preset]) => !isEmpty || preset !== 'other');

/** The value at ['git', 'base'], or undefined. */
export const valueAt = (config, where) => where.reduce((value, name) => value?.[name], config);

/** A copy with one value changed. Undefined removes the key and any empty parent. */
export function withValue(config, [name, ...rest], value) {
  if (rest.length === 0) {
    if (value === undefined) {
      const { [name]: _, ...others } = config;
      return others;
    }
    return { ...config, [name]: value };
  }
  const nested = withValue(config[name] ?? {}, rest, value);
  if (value === undefined && Object.keys(nested).length === 0) {
    const { [name]: _, ...others } = config;
    return others;
  }
  return { ...config, [name]: nested };
}

const setAnswer = (config, { where, omitNull }, value) =>
  withValue(config, where, omitNull && value === null ? undefined : value);

/** The errors that the change itself brings: an old one must not block another answer. */
function errorsAfter(config, question, value) {
  const before = readErrors(config);
  return readErrors(setAnswer(config, question, value)).filter((error) => !before.includes(error));
}

const describeCheck = ({ name, run, when, paths }) =>
  `${name}: ${run}${when ? ' (só na última fase)' : ''}${paths ? ` (se mudar ${paths.join(', ')})` : ''}`;

function show(value) {
  if (value === true) return 'sim';
  if (value === false) return 'não';
  if (value === null || value === undefined) return '—';
  if (!Array.isArray(value)) return String(value);
  if (value.length === 0) return '—';
  return value.map((item) => (typeof item === 'string' ? item : item.name)).join(', ');
}

// Each kind asks and returns the value to write. The question and why it
// matters are already on the screen.
const KINDS = {
  async text({ ask, current, parse = (answer) => answer, check }) {
    const answer = await ask('Resposta', String(current ?? ''), (text) => check(parse(text)));
    return parse(answer);
  },
  /** `-` clears it. */
  async optional({ ask, current, parse = (answer) => answer, check }) {
    const read = (text) => ([NONE, ''].includes(text) ? null : parse(text));
    return read(await ask(`Resposta (${NONE} para nenhum)`, String(current ?? NONE), (text) => check(read(text))));
  },
  /** Null is not "no": it has to be answered. */
  async yesNo({ ask, current }) {
    const usual = current ? 's' : 'n';
    return isYes(await ask('Resposta (s/n)', current === null ? '' : usual, isYesNo));
  },
  async choice({ ask, current, options, check, other }) {
    options.forEach(([, text], index) => console.log(`  ${index + 1}) ${text}`));
    if (other) console.log(`  ${other}`);
    const position = options.findIndex(([value]) => value === current);
    const read = (text) => (/^\d+$/.test(text) ? options[text - 1]?.[0] : text);
    const answer = await ask('Escolha', position < 0 ? (current ?? '') : String(position + 1), (text) => {
      const value = read(text);
      const isListed = options.some(([option]) => option === value);
      if (value === undefined || value === '' || (!other && !isListed)) return `Responda de 1 a ${options.length}.`;
      return check(value);
    });
    return read(answer);
  },
  /** Commands may have commas: one per line. */
  async lines({ ask, current, check }) {
    current.forEach((line) => console.log(`  ${line}`));
    if (current.length > 0 && isYes(await ask('Manter estes? (s/n)', 's', isYesNo))) return current;
    const lines = [];
    for (;;) {
      const line = await ask('Um por linha, vazio termina', '', (text) => text === '' || check([...lines, text]));
      if (line === '') return lines;
      lines.push(line);
    }
  },
  async checks({ ask, current, detected, check }) {
    const names = current.map(({ name }) => name);
    const known = [...current, ...detected.filter(({ name }) => !names.includes(name))];
    known.forEach((item, index) => console.log(`  ${index + 1}) ${describeCheck(item)}`));
    let chosen = [];
    if (known.length > 0) {
      const usual = current.length > 0 ? current : detected;
      const numbers = usual.map((item) => known.indexOf(item) + 1).join(',');
      const answer = await ask(`Números das que devem rodar (${NONE} para nenhuma)`, numbers, (text) => {
        const list = text.split(',').map(Number);
        return text === NONE || list.every((number) => known[number - 1]) || 'Separe por vírgula, como 1,2.';
      });
      chosen = answer === NONE ? [] : known.filter((_, index) => answer.split(',').map(Number).includes(index + 1));
    }
    const read = (text) => {
      const [, name, run] = text.match(/^([^:]+):\s+(.+)$/) ?? [];
      return { name: name?.trim(), run };
    };
    for (;;) {
      const answer = await ask('Outra checagem, como "tipos: npx tsc --noEmit" (vazio termina)', '', (text) => {
        if (text === '') return true;
        return read(text).run ? check([...chosen, read(text)]) : 'Use nome, dois-pontos, espaço e o comando.';
      });
      if (answer === '') return chosen;
      chosen.push(read(answer));
    }
  },
};

const isLocalOnly = (config) => valueAt(config, ['git', 'visible']) === false;

/** Several are a doubt; none is not: the usual path is good for a new one. */
function suggestRoadmap({ roadmap, roadmapCandidates }, config) {
  if (roadmapCandidates.length > 1) return null;
  return roadmap ?? (isLocalOnly(config) ? '.harness/specs/roadmap.md' : undefined);
}

const effortDefault = (providerId, role) => (config) => {
  const usual = PROVIDERS[providerId].defaults[role];
  const model =
    valueAt(config, ['providers', providerId, role, 'model']) ??
    (providerId === 'claude' ? valueAt(config, ['models', role]) : undefined) ??
    usual.model;
  return (model === usual.model && usual.effort) || null;
};

/**
 * `suggest` receives what was detected and the answers so far. It returns null
 * when only the user knows, and undefined when the default is good.
 * `finding` is the name of the answer in what was detected.
 */
export const QUESTIONS = [
  { where: ['name'], name: 'Nome do projeto', label: 'Qual é o nome do projeto?', kind: 'optional', finding: 'name', isAlwaysAsked: true, suggest: ({ name }) => name },
  { where: ['preset'], name: 'Tipo do projeto', label: 'Qual é o tipo do projeto?', kind: 'choice', finding: 'preset', options: presetsFor, suggest: ({ preset }) => preset },
  {
    where: ['architecture'],
    name: 'Arquitetura',
    label: 'Qual arquitetura o agente deve seguir?',
    kind: 'choice',
    finding: 'architecture',
    options: ({ preset }) => [[null, 'Nenhuma em especial: segue o que o código já faz'], ...architecturesOf(preset).map(([name, text]) => [name, text])],
    other: 'ou o caminho de um documento .md do projeto que a descreve',
    // The one found belongs to the type found: the user may have answered another.
    suggest: ({ architecture, preset }, config) => {
      if (architecturesOf(config.preset).length === 0) return undefined;
      return config.preset === preset ? architecture : null;
    },
  },
  { where: ['personalData'], name: 'Dados pessoais', label: 'O projeto trata dados pessoais?', kind: 'yesNo', finding: 'personalData', suggest: ({ personalData }) => personalData },
  { where: ['checks'], name: 'Checagens', label: 'Quais comandos conferem cada fase?', kind: 'checks', finding: 'checks', suggest: ({ checks }) => checks },
  { where: ['setup'], name: 'Preparação', label: 'O que precisa rodar antes, como subir o banco local?', kind: 'lines', finding: 'setup', suggest: ({ setup }) => setup },
  { where: ['git', 'visible'], name: 'Harness no Git', label: 'Os arquivos do harness podem ir para o Git?', kind: 'yesNo' },
  {
    where: ['tasks', 'roadmap'],
    name: 'Roadmap',
    label: 'Qual é o caminho do roadmap?',
    kind: 'text',
    finding: 'roadmap',
    note: ({ roadmapCandidates }) => (roadmapCandidates.length > 1 ? `Achei mais de um: ${list.format(roadmapCandidates)}` : null),
    suggest: suggestRoadmap,
  },
  { where: ['git', 'base'], name: 'Branch base', label: 'Qual é a branch base?', kind: 'text', finding: 'base', suggest: ({ base, sources }) => (sources.base.length > 0 ? base : undefined) },
  { where: ['git', 'branch'], name: 'Formato da branch', label: 'Formato da branch de cada funcionalidade', kind: 'text' },
  { where: ['git', 'openPr'], name: 'Abrir PR', label: 'Fazer push e abrir PR no fim?', kind: 'yesNo' },
  { where: ['provider'], name: 'Agente', label: 'Qual agente executa as fases?', kind: 'choice', options: () => Object.values(PROVIDERS).map(({ id, label }) => [id, label]) },
  { where: ['fallback'], name: 'Agente reserva', label: 'O outro agente continua quando este parar?', kind: 'yesNo' },
  { where: ['models', 'implement'], name: 'Claude: implementa', label: 'Modelo do Claude Code que implementa', kind: 'text' },
  { where: ['models', 'review'], name: 'Claude: revisa', label: 'Modelo do Claude Code que revisa', kind: 'text' },
  { where: ['providers', 'claude', 'implement', 'effort'], name: 'Claude: esforço (impl.)', label: 'Esforço do Claude Code ao implementar', kind: 'choice', options: () => EFFORT_OPTIONS, omitNull: true, defaultValue: effortDefault('claude', 'implement') },
  { where: ['providers', 'claude', 'review', 'effort'], name: 'Claude: esforço (rev.)', label: 'Esforço do Claude Code ao revisar', kind: 'choice', options: () => EFFORT_OPTIONS, omitNull: true, defaultValue: effortDefault('claude', 'review') },
  { where: ['providers', 'agy', 'implement', 'model'], name: 'Agy: implementa', label: 'Modelo do Antigravity CLI que implementa', kind: 'text', defaultValue: PROVIDERS.agy.defaults.implement.model },
  { where: ['providers', 'agy', 'review', 'model'], name: 'Agy: revisa', label: 'Modelo do Antigravity CLI que revisa', kind: 'text', defaultValue: PROVIDERS.agy.defaults.review.model },
  { where: ['providers', 'agy', 'implement', 'effort'], name: 'Agy: esforço (impl.)', label: 'Esforço do Antigravity CLI ao implementar', kind: 'choice', options: () => EFFORT_OPTIONS, omitNull: true, defaultValue: effortDefault('agy', 'implement') },
  { where: ['providers', 'agy', 'review', 'effort'], name: 'Agy: esforço (rev.)', label: 'Esforço do Antigravity CLI ao revisar', kind: 'choice', options: () => EFFORT_OPTIONS, omitNull: true, defaultValue: effortDefault('agy', 'review') },
  { where: ['limits', 'attempts'], name: 'Tentativas por fase', label: 'Tentativas por fase', kind: 'text', parse: Number },
  { where: ['limits', 'timeout'], name: 'Limite de cada sessão', label: 'Limite de cada sessão (ex.: 30m, 1h)', kind: 'text' },
  { where: ['limits', 'maxCostUsd'], name: 'Teto de custo (US$)', label: 'Teto de custo de cada execução, em US$', kind: 'optional', parse: Number },
  { where: ['onFailure', 'countdown'], name: 'Contagem na falha', label: 'Quanto esperar sua resposta quando uma fase falha', kind: 'text' },
  { where: ['onFailure', 'maxFailedInRow'], name: 'Falhas seguidas', label: 'Quantas funcionalidades seguidas podem falhar', kind: 'text', parse: Number },
  { where: ['onQuota', 'maxWait'], name: 'Espera pela cota', label: 'Espera máxima pela renovação da cota', kind: 'text' },
  { where: ['protect', 'localEnv'], name: 'Variáveis locais', label: 'Variáveis que só podem apontar para esta máquina, como DATABASE_URL', kind: 'lines', finding: 'databaseVariables', suggest: ({ databaseVariables }) => databaseVariables },
  { where: ['protect', 'blankEnv'], name: 'Variáveis escondidas', label: 'Variáveis que o agente deve receber vazias, como chaves de produção', kind: 'lines' },
  { where: ['protect', 'paths'], name: 'Pastas proibidas', label: 'Pastas ou arquivos que o agente não pode alterar', kind: 'lines' },
  { where: ['protect', 'commands'], name: 'Comandos proibidos', label: 'Comandos que o agente não pode rodar', kind: 'lines' },
];

const defaultOf = ({ where, defaultValue }, config) =>
  defaultValue !== undefined ? (typeof defaultValue === 'function' ? defaultValue(config) : defaultValue) : valueAt(DEFAULTS, where);
const currentOf = (question, config) => valueAt(config, question.where) ?? defaultOf(question, config);

export const suggestionOf = ({ suggest }, detected, config) => suggest?.(detected, config);

export function showValue(question, config) {
  const value = currentOf(question, config);
  return question.options?.(config).find(([option]) => option === value)?.[1] ?? show(value);
}

/**
 * Asks one question and returns the configuration with the answer. A null
 * suggestion leaves it without a default.
 */
export async function askQuestion(ask, question, config, detected, suggestion) {
  const { where, kind, label, note, options, ...rest } = question;
  const isList = ['lines', 'checks'].includes(kind);
  const usual = suggestion === null ? null : (suggestion ?? currentOf(question, config));
  const current = valueAt(config, where) ?? usual ?? (isList ? [] : null);
  const check = (value) => errorsAfter(config, question, value)[0] ?? true;
  console.log(['', label, ...explain(question), note?.(detected)].filter((line) => typeof line === 'string').join('\n'));
  const value = await KINDS[kind]({
    ...rest,
    ask,
    current,
    check,
    detected: detected.checks,
    options: options?.(config, detected),
  });
  return setAnswer(config, question, value);
}
