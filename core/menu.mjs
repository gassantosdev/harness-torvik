// Entry point of `torvik`: asks what to run and then calls loop.sh.
// With arguments (`torvik <phases.md>`), skips the questions.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

import { applyConfig } from './config.mjs';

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
const NOTIFIER = path.join(path.dirname(SCRIPT), '../notify/webhook.sh');

const isText = (value) =>
  /^\S+$/.test(value) || 'Informe um valor sem espaços.';
const isYesNo = (value) =>
  /^(s|sim|n|não|nao)$/i.test(value) || 'Responda s ou n.';
const isYes = (value) => /^s/i.test(value);

// The configuration, or a variable set in the shell, is the default shown.
const SETTINGS = [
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
    env: 'RALPH_NOTIFY_CMD',
    label: 'Comando de notificação (por fase e no fim)',
    value: process.env.RALPH_NOTIFY_CMD || NOTIFIER,
    validate: () => true,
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

function run(args, extraEnv = {}) {
  // Ctrl+C reaches loop.sh too: wait for it instead of leaving first.
  process.on('SIGINT', () => {});
  const document = args.find((arg) => !arg.startsWith('-'));
  const [command, ...rest] =
    document && isRoadmap(document)
      ? ['node', ROADMAP_RUNNER, 'run']
      : ['bash', SCRIPT];
  const child = spawn(command, [...rest, ...args], {
    stdio: 'inherit',
    env: { ...process.env, ...extraEnv },
  });
  child.on('exit', (code) => process.exit(code ?? 1));
}

function cancel() {
  console.log('\nCancelado. Nada foi executado.');
  process.exit(1);
}

function checkDocument(file) {
  if (!existsSync(file) || !statSync(file).isFile())
    return 'Arquivo não encontrado.';
  return (
    /^## (Fase \d+|Funcionalidades)/m.test(readFileSync(file, 'utf8')) ||
    "O arquivo não é um roadmap nem um documento de fases ('## Fase N')."
  );
}

const isRoadmap = (file) =>
  existsSync(file) &&
  statSync(file).isFile() &&
  /^## Funcionalidades/m.test(readFileSync(file, 'utf8'));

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
  const terminal = createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  terminal.on('SIGINT', cancel);
  const lines = terminal[Symbol.asyncIterator]();

  /** Repeats the question until the answer is valid. Enter keeps the default. */
  async function ask(question, fallback, validate) {
    for (;;) {
      terminal.setPrompt(`${question}${fallback ? ` [${fallback}]` : ''}: `);
      terminal.prompt();
      const { value, done } = await lines.next();
      if (done) cancel();
      const answer = value.trim() || fallback;
      const result =
        answer === '' && fallback === ''
          ? validate(answer)
          : answer && validate(answer);
      if (result === true) return answer;
      console.log(result || 'Este campo é obrigatório.');
    }
  }

  console.log('Ralph Loop\n');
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
      setting.value = await ask(setting.label, setting.value, setting.validate);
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
  console.log('\nComo acompanhar a execução?');
  console.log('  1) Apenas logs');
  console.log('  2) Painel neste terminal');
  const mode = await ask(
    'Escolha',
    process.env.RALPH_NO_PANEL === '1' ? '1' : '2',
    (answer) => /^[12]$/.test(answer) || 'Responda 1 ou 2.',
  );

  console.log('\nA execução gasta cota.');
  const start = await ask('Iniciar? (s/n)', 'n', isYesNo);
  if (!isYes(start)) cancel();
  terminal.close();

  const value = (key) => SETTINGS.find((setting) => setting.key === key).value;
  run(isYes(value('pr')) ? [document, '--pr'] : [document], {
    ...Object.fromEntries(
      SETTINGS.filter((setting) => setting.env).map((setting) => [
        setting.env,
        setting.value,
      ]),
    ),
    RALPH_OPEN_PR: isYes(value('pr')) ? '1' : '0',
    RALPH_NO_PANEL: mode === '2' ? '' : '1',
    ...branch.env,
  });
}

function print(settings) {
  for (const { label, value } of settings) {
    console.log(
      `  ${label.replace(/ \(.*\)$/, '').padEnd(34)} ${value || '(nenhum)'}`,
    );
  }
}

const args = process.argv.slice(2);
if (args.length > 0) run(args);
else await main();
