// Reads torvik.config.json, in the root of the project.
//
// Usage (called by loop.sh only):
//   node core/config.mjs all   one JSON object:
//     env      the RALPH_* variables of the run, NAME=value
//     setup    the commands
//     checks   four items per check: name, when, paths (JSON) and command
//     protect  the protect group
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { findErrors } from './config-schema.mjs';
import { DEFAULT_PROVIDER, providerOf, PROVIDERS } from './providers/index.mjs';

export const CONFIG_FILE = 'torvik.config.json';
const VERSION = 1;

export const DEFAULTS = {
  architecture: null,
  personalData: false,
  tasks: { source: 'files', roadmap: 'docs/specs/roadmap.md' },
  git: { base: 'main', branch: 'feat/{feature}', openPr: false, visible: true },
  setup: [],
  provider: DEFAULT_PROVIDER,
  // The other agent goes on when this one has no quota or is down.
  fallback: false,
  // Only of Claude Code, as before there was a choice. `providers` is for any of them.
  models: { implement: 'sonnet', review: 'opus' },
  providers: {},
  limits: { attempts: 3, timeout: '30m', maxCostUsd: null },
  onFailure: { countdown: '5m', maxFailedInRow: 2 },
  onQuota: { maxWait: '5h', pauseAt: 0.95 },
  protect: { paths: [], appendOnly: [], commands: [], blankEnv: [], localEnv: [] },
};

const UNITS_MS = { s: 1000, m: 60_000, h: 3_600_000 };
/** "30m" in milliseconds. */
export const toMs = (duration) => Number(duration.slice(0, -1)) * UNITS_MS[duration.at(-1)];

const isObject = (value) =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The other fields may have changed in another version: only it is reported. */
function findVersionError({ version }) {
  if (version === undefined) return 'version: campo obrigatório ausente';
  if (!Number.isInteger(version) || version < 1) return 'version: esperado um número inteiro, como 1';
  if (version > VERSION)
    return `version: a versão ${version} é mais nova que esta instalação, que lê até a ${VERSION}. Atualize o Torvik`;
  return null;
}

/** Every problem of a configuration, one text each. */
export function readErrors(value) {
  const versionError = isObject(value) ? findVersionError(value) : null;
  return versionError ? [versionError] : findErrors(value);
}

/** The configuration with the defaults filled in. Throws with every problem. */
export function parseConfig(text) {
  let value;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new Error(`${CONFIG_FILE} não é um JSON válido: ${error.message}`);
  }
  const errors = readErrors(value);
  if (errors.length > 0)
    throw new Error(`${CONFIG_FILE} tem erros:\n${errors.map((error) => `  - ${error}`).join('\n')}`);

  const filled = Object.entries(DEFAULTS).map(([name, fallback]) => [
    name,
    isObject(fallback) ? { ...fallback, ...value[name] } : (value[name] ?? fallback),
  ]);
  return { ...value, ...Object.fromEntries(filled) };
}

export function loadConfig(directory = process.cwd()) {
  let text;
  try {
    text = readFileSync(path.join(directory, CONFIG_FILE), 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    throw new Error(`falta o ${CONFIG_FILE} em ${directory}. Crie com \`tvk init\`.`);
  }
  return parseConfig(text);
}

/** Model and effort of a role. A model of one provider never reaches another. */
function choiceOf(config, { id, defaults }, role) {
  const chosen = config.providers[id]?.[role] ?? {};
  const model = chosen.model ?? (id === DEFAULT_PROVIDER ? config.models[role] : defaults[role].model);
  return { model, effort: chosen.effort ?? effortFor(model, defaults[role]) };
}

/** The effort of the default model may not exist in another one. */
const effortFor = (model, usual) => (model === usual.model ? usual.effort : '');

/** What each role uses, with the variables of the shell first. */
function modelsOf(config, provider, env) {
  const pick = (role, modelName, effortName) => {
    const choice = choiceOf(config, provider, role);
    const model = env[modelName] || choice.model;
    if (!provider.acceptsModel(model)) throw new Error(`O modelo "${model}" não existe no ${provider.label}. Corrija ${env[modelName] ? modelName : `providers.${provider.id}.${role}.model`}.`);
    return { [modelName]: model, [effortName]: env[effortName] ?? (model === choice.model ? choice.effort : effortFor(model, provider.defaults[role])) };
  };
  return { ...pick('implement', 'RALPH_MODEL', 'RALPH_EFFORT'), ...pick('review', 'RALPH_REVIEW_MODEL', 'RALPH_REVIEW_EFFORT') };
}

/** The variables of the run. One set in the shell wins over the file. */
export function toEnvironment(config, env = process.env) {
  const provider = providerOf(env.RALPH_PROVIDER || config.provider);
  const fromFile = {
    RALPH_ROADMAP: config.tasks.roadmap,
    RALPH_BASE_BRANCH: config.git.base,
    RALPH_BRANCH_FORMAT: config.git.branch,
    RALPH_OPEN_PR: config.git.openPr ? '1' : '0',
    RALPH_MAX_ATTEMPTS: String(config.limits.attempts),
    RALPH_TIMEOUT: config.limits.timeout,
    RALPH_FALLBACK: config.fallback ? '1' : '0',
    RALPH_MAX_COST: String(config.limits.maxCostUsd ?? ''),
  };
  // An empty cost is a choice: no limit.
  const isSet = (name) => (name === 'RALPH_MAX_COST' ? env[name] !== undefined : env[name]);
  return {
    ...Object.fromEntries(Object.entries(fromFile).map(([name, value]) => [name, isSet(name) ? env[name] : value])),
    RALPH_PROVIDER: provider.id,
    ...modelsOf(config, provider, env),
  };
}

/** The agents of the run, the preferred one first, each with the variables it needs. */
export function agentsOf(config, env = process.env) {
  const settings = toEnvironment(config, env);
  const main = settings.RALPH_PROVIDER;
  const others = settings.RALPH_FALLBACK === '1' ? Object.keys(PROVIDERS).filter((id) => id !== main) : [];
  const describe = (id, { RALPH_PROVIDER, RALPH_MODEL, RALPH_REVIEW_MODEL, RALPH_EFFORT, RALPH_REVIEW_EFFORT }) => {
    const { label, hasCost, signature, binary } = providerOf(id);
    return { id, label, hasCost, signature, binary: binary(), env: { RALPH_PROVIDER, RALPH_MODEL, RALPH_REVIEW_MODEL, RALPH_EFFORT, RALPH_REVIEW_EFFORT } };
  };
  // The models in the shell are of the main one.
  return [describe(main, settings), ...others.map((id) => describe(id, toEnvironment(config, { RALPH_PROVIDER: id })))];
}

/** Loads the file of the current project into the environment of this process. */
export function applyConfig() {
  Object.assign(process.env, toEnvironment(loadConfig()));
}

// No value has a line break: the schema refuses it.
export const LISTINGS = {
  env: (config) =>
    Object.entries(toEnvironment(config)).map(([name, value]) => `${name}=${value}`),
  setup: ({ setup }) => setup,
  checks: ({ checks }) =>
    checks.flatMap(({ name, when, paths, run }) => [
      name,
      when ?? 'always',
      JSON.stringify(paths ?? []),
      run,
    ]),
};

/** Everything the loop needs, in one read. */
const listAll = (config) => ({
  ...Object.fromEntries(Object.entries(LISTINGS).map(([name, list]) => [name, list(config)])),
  protect: config.protect,
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv[2] !== 'all') throw new Error('uso: config.mjs all');
    console.log(JSON.stringify(listAll(loadConfig())));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
