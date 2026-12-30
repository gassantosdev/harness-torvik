// The harness rules in the format of the Claude Code flags. They come from the
// installation, so the project's own .claude keeps working beside them. The
// checks and the preset come from torvik.config.json, in the current directory.
//
// Usage (called by loop.sh only):
//   node core/rules.mjs all        the four below, in one JSON object
//   node core/rules.mjs settings   JSON for --settings
//   node core/rules.mjs agents     JSON for --agents
//   node core/rules.mjs prompt     instructions of the session that implements
//   node core/rules.mjs checks     JSON list of the checks of every phase: run and paths
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { readArchitecture } from './architectures.mjs';
import { loadConfig } from './config.mjs';

const HARNESS = path.resolve(import.meta.dirname, '..');
const AGENTS_DIR = path.join(HARNESS, 'claude/agents');

/** What only holds for one kind of project: `implement` or `review`. */
const readPreset = (preset, role) =>
  readFileSync(path.join(HARNESS, 'presets', preset, `${role}.md`), 'utf8').trim();

/** The choices of the project: the same text for who writes and who reviews. */
const readChoices = ({ architecture, personalData }) =>
  [
    readArchitecture(architecture),
    personalData ? readFileSync(path.join(HARNESS, 'presets/personal-data.md'), 'utf8').trim() : '',
  ].filter(Boolean);

const implementRules = (config) => [readPreset(config.preset, 'implement'), ...readChoices(config)].join('\n\n');

function reviewRules(config) {
  const choices = readChoices(config);
  return [
    readPreset(config.preset, 'review'),
    ...(choices.length > 0 ? ['Reprove também o código novo que foge destas regras:', ...choices] : []),
  ].join('\n\n');
}

const readPrompt = (config) =>
  readFileSync(path.join(HARNESS, 'claude/prompts/implement-phase.md'), 'utf8')
    .trim()
    .replace('__PRESET__', () => implementRules(config));

/** Hooks need absolute paths: they run from the project. The agent may run the checks. */
function readSettings({ checks, preset }) {
  const text = readFileSync(path.join(HARNESS, 'claude/settings.json'), 'utf8');
  const settings = JSON.parse(text, (_, value) =>
    typeof value === 'string' ? value.replaceAll('__TORVIK__', HARNESS) : value,
  );
  const ofPreset = JSON.parse(readFileSync(path.join(HARNESS, 'presets', preset, 'permissions.json'), 'utf8'));
  settings.permissions.allow.push(...ofPreset, ...checks.map(({ run }) => `Bash(${run})`));
  return settings;
}

/** The commands the test runner is told to run. */
function describeChecks(checks) {
  const commandsOf = (list) => 
    list
      .map(({ run, paths = [] }, index) => {
        const condition = paths.length > 0 ? ` (só se houver mudança em ${paths.join(', ')})` : '';
        return `${index + 1}. \`${run}\`${condition}`;
      })
      .join('\n');
  const always = checks.filter(({ when }) => !when);
  const last = checks.filter(({ when }) => when);
  return [
    commandsOf(always) || 'O projeto não tem checagem para toda fase.',
    ...(last.length > 0 ? [`Rode só se o pedido mandar:\n\n${commandsOf(last)}`] : []),
  ].join('\n\n');
}

function readAgent(file, config) {
  const text = readFileSync(path.join(AGENTS_DIR, file), 'utf8');
  const match = text.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!match) throw new Error(`${file} não tem o cabeçalho do agente.`);
  const fields = Object.fromEntries(
    match[1].split('\n').map((line) => {
      const colon = line.indexOf(':');
      return [line.slice(0, colon), line.slice(colon + 1).trim()];
    }),
  );
  const { name, description, tools, model } = fields;
  if (!name || !description || !tools || !model)
    throw new Error(`${file} precisa de name, description, tools e model.`);
  const prompt = match[2]
    .trim()
    .replace('__CHECKS__', () => describeChecks(config.checks))
    .replace('__PRESET__', () => reviewRules(config));
  return [name, { description, prompt, tools: tools.split(/,\s*/), model }];
}

const readAgents = (config) =>
  Object.fromEntries(
    readdirSync(AGENTS_DIR)
      .filter((file) => file.endsWith('.md'))
      .map((file) => readAgent(file, config)),
  );

const readPhaseChecks = ({ checks }) =>
  checks.filter(({ when }) => !when).map(({ run, paths = [] }) => ({ run, paths }));

const readers = {
  settings: readSettings,
  agents: readAgents,
  prompt: readPrompt,
  checks: readPhaseChecks,
  all: (config) => ({
    settings: readSettings(config),
    agents: readAgents(config),
    prompt: readPrompt(config),
    checks: readPhaseChecks(config),
  }),
};
const read = readers[process.argv[2]];
if (!read) {
  console.error('Uso: rules.mjs <all|settings|agents|prompt|checks>');
  process.exit(1);
}
const rules = read(loadConfig());
console.log(typeof rules === 'string' ? rules : JSON.stringify(rules));
