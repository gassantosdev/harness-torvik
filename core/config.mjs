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

export const CONFIG_FILE = 'torvik.config.json';
const VERSION = 1;

export const DEFAULTS = {
  architecture: null,
  personalData: false,
  tasks: { source: 'files', roadmap: 'docs/specs/roadmap.md' },
  git: { base: 'main', branch: 'feat/{feature}', openPr: false, visible: true },
  setup: [],
  models: { implement: 'sonnet', review: 'opus' },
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
    throw new Error(`falta o ${CONFIG_FILE} em ${directory}. Crie com \`vik init\`.`);
  }
  return parseConfig(text);
}

/** The variables of the run. One set in the shell wins over the file. */
export function toEnvironment(config, env = process.env) {
  const fromFile = {
    RALPH_ROADMAP: config.tasks.roadmap,
    RALPH_BASE_BRANCH: config.git.base,
    RALPH_BRANCH_FORMAT: config.git.branch,
    RALPH_OPEN_PR: config.git.openPr ? '1' : '0',
    RALPH_MODEL: config.models.implement,
    RALPH_REVIEW_MODEL: config.models.review,
    RALPH_MAX_ATTEMPTS: String(config.limits.attempts),
    RALPH_TIMEOUT: config.limits.timeout,
    RALPH_MAX_COST: String(config.limits.maxCostUsd ?? ''),
  };
  // An empty cost is a choice: no limit.
  const isSet = (name) => (name === 'RALPH_MAX_COST' ? env[name] !== undefined : env[name]);
  return Object.fromEntries(
    Object.entries(fromFile).map(([name, value]) => [name, isSet(name) ? env[name] : value]),
  );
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
