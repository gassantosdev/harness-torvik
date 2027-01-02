// `tvk` without arguments: asks what to run and starts it in the background.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { startAndWatch } from './cli.mjs';
import { helpText } from './commands.mjs';
import { applyConfig, loadConfig, toEnvironment } from './config.mjs';
import { isRoadmap } from './document.mjs';
import { PROVIDERS } from './providers/index.mjs';
import { Cancelled, isYes, isYesNo, openTerminal } from './terminal.mjs';

/** Before the configuration fills it. */
let shell = { ...process.env };
try {
  applyConfig();
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
const DEFAULT_ROADMAP = process.env.RALPH_ROADMAP;

const SCRIPT = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  'loop.sh',
);

const ROADMAP_RUNNER = path.join(path.dirname(SCRIPT), 'roadmap.mjs');

const isText = (value) =>
  /^\S+$/.test(value) || 'Informe um valor sem espaços.';

// The configuration, or a variable set in the shell, is the default shown.
const SETTINGS = [
  {
    env: 'RALPH_PROVIDER',
    label: `Agente (${Object.keys(PROVIDERS).join(' ou ')})`,
    value: process.env.RALPH_PROVIDER,
    validate: (value) => Object.hasOwn(PROVIDERS, value) || `Responda ${Object.keys(PROVIDERS).join(' ou ')}.`,
    onChange: suggestModels,
  },
  {
    key: 'fallback',
    label: 'Agente reserva (s/n)',
    value: process.env.RALPH_FALLBACK === '1' ? 's' : 'n',
    validate: isYesNo,
  },
  {
    env: 'RALPH_MODEL',
    label: 'Modelo que implementa',
    value: process.env.RALPH_MODEL,
    validate: isText,
  },
  {
    env: 'RALPH_REVIEW_MODEL',
    label: 'Modelo que revisa',
    value: process.env.RALPH_REVIEW_MODEL,
    validate: isText,
  },
  {
    env: 'RALPH_MAX_ATTEMPTS',
    label: 'Tentativas por fase',
    value: process.env.RALPH_MAX_ATTEMPTS,
    validate: (value) =>
      /^[1-9]\d*$/.test(value) || 'Informe um número a partir de 1.',
  },
  {
    env: 'RALPH_TIMEOUT',
    label: 'Limite de cada sessão (ex.: 30m, 1h)',
    value: process.env.RALPH_TIMEOUT,
    validate: (value) =>
      /^[1-9]\d*[smh]$/.test(value) || 'Use um número seguido de s, m ou h.',
  },
  {
    env: 'RALPH_BASE_BRANCH',
    label: 'Branch de destino do PR',
    value: process.env.RALPH_BASE_BRANCH,
    validate: isText,
  },
  {
    env: 'RALPH_MAX_COST',
    label: 'Teto de custo da execução em US$ (vazio: sem teto)',
    value: process.env.RALPH_MAX_COST,
    validate: (value) =>
      value === '' ||
      /^\d+(\.\d+)?$/.test(value) ||
      'Informe um número, como 10 ou 7.5.',
  },
  {
    key: 'pr',
    label: 'Fazer push e abrir PR no fim (s/n)',
    value: process.env.RALPH_OPEN_PR === '1' ? 's' : 'n',
    validate: isYesNo,
  },
];

const MODEL_VARIABLES = ['RALPH_MODEL', 'RALPH_REVIEW_MODEL'];
const EFFORT_VARIABLES = ['RALPH_EFFORT', 'RALPH_REVIEW_EFFORT'];
const settingOf = (name) => SETTINGS.find(({ env }) => env === name);

/** The models of one agent do not exist in the other, the ones set in the shell included. */
function suggestModels(provider) {
  shell = Object.fromEntries(Object.entries(shell).filter(([name]) => ![...MODEL_VARIABLES, ...EFFORT_VARIABLES].includes(name)));
  const env = toEnvironment(loadConfig(), { ...shell, RALPH_PROVIDER: provider });
  for (const name of MODEL_VARIABLES) settingOf(name).value = env[name];
}

/** The effort that goes with the chosen models. */
function readEfforts() {
  const chosen = ['RALPH_PROVIDER', ...MODEL_VARIABLES].map((name) => [name, settingOf(name).value]);
  const env = toEnvironment(loadConfig(), { ...shell, ...Object.fromEntries(chosen) });
  return Object.fromEntries(EFFORT_VARIABLES.map((name) => [name, env[name]]));
}

function cancel() {
  throw new Cancelled('Cancelado.');
}

function checkDocument(file) {
  if (!existsSync(file) || !statSync(file).isFile())
    return 'Arquivo não encontrado.';
  return (
    /^## (Fase \d+|Funcionalidades)/m.test(readFileSync(file, 'utf8')) ||
    "O arquivo não é um roadmap nem um documento de fases ('## Fase N')."
  );
}

/** The roadmap when it exists; otherwise the only phases document. */
function suggestDocument() {
  if (existsSync(DEFAULT_ROADMAP)) return DEFAULT_ROADMAP;
  const directory = path.dirname(DEFAULT_ROADMAP);
  if (!existsSync(directory)) return '';
  const files = readdirSync(directory).filter((name) =>
    /^fases-.*\.md$/.test(name),
  );
  return files.length === 1 ? path.join(directory, files[0]) : '';
}

/** What loop.sh would do with the branch, asking when it can't know. */
async function chooseBranch(document, base, ask) {
  const plan = (choice) => {
    const result = spawnSync('bash', [SCRIPT, document, '--branch-plan'], {
      encoding: 'utf8',
      env: { ...process.env, RALPH_BASE_BRANCH: base, RALPH_BRANCH: choice },
    });
    const [action, target, current, , note] = result.stdout.trim().split('\t');
    if (result.status !== 0 || !action) {
      console.log(result.stdout + result.stderr);
      cancel();
    }
    return { action, target, current, note };
  };

  let choice = process.env.RALPH_BRANCH ?? '';
  let next = plan(choice);

  if (next.action === 'ask') {
    console.log(`\nAtenção: ${next.note}`);
    console.log(`  1) Criar ${next.target} a partir de ${base}`);
    console.log(`  2) Criar ${next.target} a partir de ${next.current}`);
    console.log(`  3) Rodar na própria ${next.current}`);
    console.log('  4) Cancelar');
    const answer = await ask(
      'Escolha',
      '',
      (value) => /^[1-4]$/.test(value) || 'Responda de 1 a 4.',
    );
    if (answer === '4') cancel();
    choice = { 1: 'base', 2: 'current', 3: 'here' }[answer];
    next = plan(choice);
  }

  if (next.action === 'blocked') {
    console.log(`\nNão dá para continuar: ${next.note}`);
    cancel();
  }
  const description = {
    stay: `${next.target} (atual, continua)`,
    here: `${next.target} (atual)`,
    switch: `${next.target} (já existe, será retomada)`,
    create: `${next.target} (será criada a partir de ${choice === 'current' ? next.current : base})`,
  }[next.action];
  return { description, env: { RALPH_BRANCH: choice } };
}

async function main() {
  const terminal = openTerminal();
  const { ask } = terminal;

  console.log(`${helpText()}\n`);
  const document = await ask(
    'Caminho do roadmap ou de um documento de fases',
    suggestDocument(),
    checkDocument,
  );

  console.log('\nConfiguração padrão:');
  print(SETTINGS);
  const change = await ask(
    '\nUsar a configuração padrão (s) ou alterar (a)?',
    's',
    (value) => /^[sa]$/i.test(value) || 'Responda s ou a.',
  );

  if (change.toLowerCase() === 'a') {
    console.log('\nEnter mantém o valor entre colchetes.');
    for (const setting of SETTINGS) {
      const previous = setting.value;
      setting.value = await ask(setting.label, previous, setting.validate);
      if (setting.value !== previous) setting.onChange?.(setting.value);
    }
  }

  const base = SETTINGS.find((setting) => setting.env === 'RALPH_BASE_BRANCH');
  const roadmap = isRoadmap(document);
  // In a roadmap each feature gets its branch: there is nothing to choose.
  const branch = roadmap
    ? { env: {} }
    : await chooseBranch(document, base.value, ask);

  if (roadmap) {
    console.log('');
    spawnSync('node', [ROADMAP_RUNNER, 'status', document], {
      stdio: 'inherit',
      env: { ...process.env, RALPH_BASE_BRANCH: base.value },
    });
    console.log('');
  } else {
    console.log(`\nDocumento de fases: ${document}`);
    console.log(`  ${'Branch'.padEnd(34)} ${branch.description}`);
  }
  print(SETTINGS);
  console.log('\nA execução gasta cota.');
  const start = await ask('Iniciar? (s/n)', 'n', isYesNo);
  if (!isYes(start)) cancel();
  terminal.close();

  const value = (key) => SETTINGS.find((setting) => setting.key === key).value;
  const openPr = isYes(value('pr'));
  const fallback = isYes(value('fallback'));
  const env = {
    ...Object.fromEntries(SETTINGS.filter((setting) => setting.env).map((setting) => [setting.env, setting.value])),
    ...readEfforts(),
  };
  return startAndWatch(process.cwd(), path.relative(process.cwd(), path.resolve(document)), {
    openPr,
    env: { ...env, RALPH_FALLBACK: fallback ? '1' : '0', RALPH_OPEN_PR: openPr ? '1' : '0', ...branch.env },
  });
}

function print(settings) {
  for (const { label, value } of settings) {
    console.log(
      `  ${label.replace(/ \(.*\)$/, '').padEnd(34)} ${value || '(nenhum)'}`,
    );
  }
}

try {
  process.exitCode = await main();
} catch (error) {
  if (!(error instanceof Cancelled)) console.error(error.message);
  else console.log('\nCancelado. Nada foi executado.');
  // An open question would keep the process alive.
  process.exit(1);
}
