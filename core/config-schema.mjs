// The format of torvik.config.json, version 1. Each rule receives a value and
// returns what is wrong with it, as [path, message] pairs.
import path from 'node:path';

import { isArchitecture } from './architectures.mjs';
import { PROVIDERS } from './providers/index.mjs';

const TYPE_NAMES = {
  string: 'texto',
  number: 'número',
  boolean: 'true ou false',
  array: 'lista',
  object: 'objeto',
  null: 'null',
};

function typeOf(value) {
  if (value === null) return 'null';
  return Array.isArray(value) ? 'array' : typeof value;
}

const wrongType = (expected, value) => [
  ['', `esperado ${TYPE_NAMES[expected]}, veio ${TYPE_NAMES[typeOf(value)]}`],
];

/** A value of one type that also passes `isValid`. */
const scalar = (type, isValid = () => true, hint = '') => (value) => {
  if (typeOf(value) !== type) return wrongType(type, value);
  return isValid(value) ? [] : [['', hint]];
};

const matching = (pattern, hint) => scalar('string', (value) => pattern.test(value), hint);
const alternatives = new Intl.ListFormat('pt-BR', { type: 'disjunction' });
const oneOf = (...options) =>
  scalar('string', (value) => options.includes(value), `use ${alternatives.format(options)}`);
const nullable = (rule) => (value) => (value === null ? [] : rule(value));

const listOf = (rule) => (value) =>
  typeOf(value) === 'array'
    ? value.flatMap((item, index) =>
        rule(item).map(([where, message]) => [`[${index}]${where}`, message]),
      )
    : wrongType('array', value);

/** An object without other fields. Those outside `optional` must be there. */
const shape = (fields, optional = Object.keys(fields)) => (value) => {
  if (typeOf(value) !== 'object') return wrongType('object', value);
  const unknown = Object.keys(value)
    .filter((name) => !Object.hasOwn(fields, name))
    .map((name) => [`.${name}`, 'campo desconhecido']);
  const known = Object.entries(fields).flatMap(([name, rule]) => {
    if (Object.hasOwn(value, name))
      return rule(value[name]).map(([where, message]) => [`.${name}${where}`, message]);
    return optional.includes(name) ? [] : [[`.${name}`, 'campo obrigatório ausente']];
  });
  return [...unknown, ...known];
};

const line = matching(/^[^\n]*\S[^\n]*$/, 'informe um texto de uma linha');
const word = matching(/^[^\s-]\S*$/, 'informe um valor sem espaços, que não comece com "-"');
const duration = matching(/^[1-9]\d*[smh]$/, 'use um número seguido de s, m ou h, como 30m');
const flag = scalar('boolean');
const count = scalar(
  'number',
  (value) => Number.isInteger(value) && value >= 1,
  'informe um número inteiro a partir de 1',
);
const projectPath = scalar(
  'string',
  (value) =>
    /^[^\n]*\S[^\n]*$/.test(value) &&
    !path.isAbsolute(value) &&
    !path.normalize(value).startsWith('..'),
  'informe um caminho relativo, dentro do projeto',
);

// A pattern or a compound command would never match, and protect nothing.
const plainPath = (value) => {
  const errors = projectPath(value);
  if (errors.length > 0 || !value.includes('*')) return errors;
  return [['', 'informe a pasta ou o arquivo, sem *']];
};
const plainCommand = matching(
  /^(?=.*\S)[^\n;&|<>()"'`]+$/,
  'informe um comando simples, sem aspas, ;, &, |, < ou >',
);

const checkRule = shape(
  { name: line, run: line, when: oneOf('last-phase'), paths: listOf(plainPath) },
  ['when', 'paths'],
);
const variableName = matching(/^[A-Za-z_]\w*$/, 'informe o nome de uma variável');

/** The names of the checks the loop does by itself. */
const RESERVED_CHECKS = ['dependencias', 'libs-sem-uso', 'revisor'];

/** Checks appear by name in the panel and in the reports. */
function checksRule(value) {
  const errors = listOf(checkRule)(value);
  if (errors.length > 0) return errors;
  const names = value.map(({ name }) => name);
  return names.flatMap((name, index) => {
    if (RESERVED_CHECKS.includes(name))
      return [[`[${index}].name`, `nome reservado ao harness: ${name}`]];
    return names.indexOf(name) < index ? [[`[${index}].name`, `nome repetido: ${name}`]] : [];
  });
}

export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const modelOf = (provider) => (value) => {
  const errors = word(value);
  if (errors.length > 0 || provider.acceptsModel(value)) return errors;
  return [['', `o modelo "${value}" não existe no ${provider.label}`]];
};
const roleRule = (provider) => shape({ model: modelOf(provider), effort: oneOf(...EFFORTS) });
const rolesRule = (provider) => shape({ implement: roleRule(provider), review: roleRule(provider) });
const providerNames = Object.keys(PROVIDERS);

const REQUIRED = ['version', 'projectId', 'preset', 'checks'];
const FIELDS = {
  version: count,
  projectId: word,
  name: nullable(line),
  preset: oneOf('nestjs', 'nextjs', 'vite', 'other'),
  architecture: nullable(scalar('string', isArchitecture, 'use um nome da lista do `tvk config`, ou um documento .md do projeto')),
  personalData: flag,
  tasks: shape({ source: oneOf('files'), roadmap: projectPath }),
  git: shape({
    base: word,
    branch: matching(/^(?=.*\{feature\})[^\s-]\S*$/, 'informe um nome sem espaços, com {feature}'),
    openPr: flag,
    visible: flag,
  }),
  setup: listOf(line),
  checks: checksRule,
  provider: oneOf(...providerNames),
  fallback: flag,
  models: shape({ implement: word, review: word }),
  providers: shape(Object.fromEntries(Object.values(PROVIDERS).map((provider) => [provider.id, rolesRule(provider)]))),
  limits: shape({
    attempts: count,
    timeout: duration,
    maxCostUsd: nullable(
      scalar('number', (value) => value > 0, 'informe um número maior que zero, ou null'),
    ),
  }),
  onFailure: shape({ countdown: duration, maxFailedInRow: count }),
  onQuota: shape({
    maxWait: duration,
    pauseAt: scalar(
      'number',
      (value) => value > 0 && value <= 1,
      'informe um número maior que 0 e até 1, como 0.95',
    ),
  }),
  protect: shape({
    paths: listOf(plainPath),
    appendOnly: listOf(plainPath),
    commands: listOf(plainCommand),
    blankEnv: listOf(variableName),
    localEnv: listOf(variableName),
  }),
};

const configRule = shape(
  FIELDS,
  Object.keys(FIELDS).filter((name) => !REQUIRED.includes(name)),
);

/** Everything wrong with a version 1 configuration, one text per problem. */
export const findErrors = (value) =>
  configRule(value).map(([where, message]) =>
    where ? `${where.replace(/^\./, '')}: ${message}` : message,
  );
