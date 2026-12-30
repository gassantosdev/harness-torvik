// The harness rules in the format of the Claude Code flags. They come from the
// installation, so the project's own .claude keeps working beside them. The
// checks come from torvik.config.json, in the current directory.
//
// Usage (called by loop.sh only):
//   node core/rules.mjs settings   JSON for --settings
//   node core/rules.mjs agents     JSON for --agents
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { loadConfig } from './config.mjs';

const HARNESS = path.resolve(import.meta.dirname, '..');
const AGENTS_DIR = path.join(HARNESS, 'claude/agents');

/** Hooks need absolute paths: they run from the project. The agent may run the checks. */
function readSettings({ checks }) {
  const text = readFileSync(path.join(HARNESS, 'claude/settings.json'), 'utf8');
  const settings = JSON.parse(text, (_, value) =>
    typeof value === 'string' ? value.replaceAll('__TORVIK__', HARNESS) : value,
  );
  settings.permissions.allow.push(...checks.map(({ run }) => `Bash(${run})`));
  return settings;
}

/** The commands the test runner is told to run. */
function describeChecks(checks) {
  const commandsOf = (list) => list.map(({ run }, index) => `${index + 1}. \`${run}\``).join('\n');
  const always = checks.filter(({ when }) => !when);
  const last = checks.filter(({ when }) => when);
  return [
    commandsOf(always) || 'O projeto não tem checagem para toda fase.',
    ...(last.length > 0 ? [`Rode só se o pedido mandar:\n\n${commandsOf(last)}`] : []),
  ].join('\n\n');
}

function readAgent(file, checks) {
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
  const prompt = match[2].trim().replace('__CHECKS__', () => describeChecks(checks));
  return [name, { description, prompt, tools: tools.split(/,\s*/), model }];
}

const readAgents = ({ checks }) =>
  Object.fromEntries(
    readdirSync(AGENTS_DIR)
      .filter((file) => file.endsWith('.md'))
      .map((file) => readAgent(file, checks)),
  );

const readers = { settings: readSettings, agents: readAgents };
const read = readers[process.argv[2]];
if (!read) {
  console.error('Uso: rules.mjs <settings|agents>');
  process.exit(1);
}
console.log(JSON.stringify(read(loadConfig())));
