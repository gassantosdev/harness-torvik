// The commands of `tvk`. Each one works from any folder of the project.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

import { COMMANDS, helpText } from './commands.mjs';
import { loadConfig, toEnvironment } from './config.mjs';
import {
  findExecution,
  listRunning,
  requestStop,
  setPaused,
  startExecution,
  waitForEnd,
} from './execution.mjs';
import { summaryOf } from './progress.mjs';
import { providerOf } from './providers/index.mjs';
import { refine } from './refine.mjs';
import { settlePending } from './start.mjs';

const CORE = import.meta.dirname;
const HARNESS = path.resolve(CORE, '..');
const RUN_OPTIONS = ['--pr', '--restart', '--fallback'];
const LEAVE_HINT = 'Use `tvk watch` para acompanhar e `tvk stop` para parar.';

function findRoot() {
  try {
    return execFileSync('git', ['rev-parse', '--show-toplevel'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return null;
  }
}

function requireRoot() {
  const root = findRoot();
  if (!root) throw new Error('Esta pasta não é de um repositório Git. Entre na pasta de um projeto.');
  return root;
}

function requireRunning() {
  const execution = findExecution(requireRoot());
  if (!execution?.isRunning) throw new Error('Não há execução neste projeto.');
  return execution;
}

/** Not spawnSync: this process must stay free to notice that the execution ended. */
function runScript(script, args, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(CORE, script), ...args], { cwd, stdio: 'inherit' });
    // The script decides what Ctrl+C does.
    const ignore = () => {};
    process.on('SIGINT', ignore);
    child.on('error', reject);
    child.on('exit', (code) => {
      process.off('SIGINT', ignore);
      resolve(code ?? 1);
    });
  });
}

export async function startAndWatch(root, document, options) {
  startExecution(root, document, await settlePending(root, document, options));
  console.log(`Execução iniciada em segundo plano. ${LEAVE_HINT}`);
  return process.stdout.isTTY ? runScript('watch.mjs', [], root) : 0;
}

/** Arguments are relative to where the user is; the scripts run from the root. */
const fromRoot = (root, file) => path.relative(root, path.resolve(file));

/** Takes `--provider` out of the arguments. It wins over the shell and the file, here and in what this process starts. */
function takeProvider(args) {
  const index = args.findIndex((arg) => /^--provider(=|$)/.test(arg));
  if (index === -1) return args;
  const isJoined = args[index].includes('=');
  const name = isJoined ? args[index].split('=')[1] : args[index + 1];
  if (!name) throw new Error('Informe o agente: --provider claude ou --provider agy.');
  process.env.RALPH_PROVIDER = providerOf(name).id;
  return args.toSpliced(index, isJoined ? 1 : 2);
}

function run(allArgs) {
  const root = requireRoot();
  const args = takeProvider(allArgs);
  const unknown = args.find((arg) => arg.startsWith('-') && !RUN_OPTIONS.includes(arg));
  if (unknown) throw new Error(`Opção desconhecida: ${unknown}`);
  const file = args.find((arg) => !arg.startsWith('-'));
  if (args.includes('--fallback')) process.env.RALPH_FALLBACK = '1';
  // Read here so that an error shows up now, not in the background.
  const { RALPH_ROADMAP, RALPH_PROVIDER, RALPH_FALLBACK } = toEnvironment(loadConfig(root));
  const document = file ? fromRoot(root, file) : RALPH_ROADMAP;
  if (!existsSync(path.join(root, document))) throw new Error(`Arquivo não encontrado: ${document}`);
  return startAndWatch(root, document, {
    openPr: args.includes('--pr'),
    // Kept with the options: another try goes on with the same agents.
    env: { RALPH_PROVIDER, RALPH_FALLBACK, ...(args.includes('--restart') ? { RALPH_RESTART: '1' } : {}) },
  });
}

const shorten = (folder) =>
  folder.startsWith(`${homedir()}/`) ? `~${folder.slice(homedir().length)}` : folder;

function ps() {
  const executions = listRunning();
  if (executions.length === 0) {
    console.log('Nenhuma execução em andamento.');
    return 0;
  }
  const rows = [
    ['PROJETO', 'FUNCIONALIDADE', 'FASE', 'SITUAÇÃO', 'PASTA', 'TOTAL'],
    ...executions.map((execution) => {
      const { feature, phase, status, percent } = summaryOf(execution);
      const { root, project } = execution;
      return [project, feature, phase, status, shorten(root), percent];
    }),
  ];
  const widths = rows[0].map((_, column) => Math.max(...rows.map((row) => row[column].length)));
  for (const row of rows)
    console.log(row.map((cell, column) => cell.padEnd(widths[column])).join('  ').trimEnd());
  return 0;
}

function pause(paused) {
  const { root } = requireRunning();
  setPaused(root, paused);
  console.log(paused ? 'Vai pausar antes da próxima etapa. Use `tvk resume` para continuar.' : 'Continuando.');
  return 0;
}

async function stop() {
  const execution = requireRunning();
  requestStop(execution);
  console.log('Parando...');
  if (!(await waitForEnd(execution.root)))
    throw new Error('A execução ainda não encerrou. Confira com `tvk ps` e tente de novo.');
  console.log('Execução parada. `tvk run` retoma da fase que faltou.');
  return 0;
}

const HANDLERS = {
  init(args) {
    const unknown = args.find((arg) => arg !== '--full');
    if (unknown) throw new Error(`Opção desconhecida: ${unknown}`);
    return runScript('init.mjs', args, findRoot() ?? process.cwd());
  },
  config: () => runScript('configure.mjs', [], requireRoot()),
  notify: () => runScript('notify.mjs', [], requireRoot()),
  doctor(args) {
    const [unknown] = takeProvider(args);
    if (unknown) throw new Error(`Opção desconhecida: ${unknown}`);
    return runScript('doctor.mjs', [], requireRoot());
  },
  refine: (args) => refine(requireRoot(), takeProvider(args).join(' ')),
  run,
  ps,
  stop,
  pause: () => pause(true),
  resume: () => pause(false),
  watch() {
    const root = findRoot();
    return root ? runScript('watch.mjs', [], root) : ps();
  },
  status(args) {
    const root = requireRoot();
    return runScript('roadmap.mjs', ['status', ...args.map((arg) => (arg === '--all' ? arg : fromRoot(root, arg)))], root);
  },
  test: () => spawnSync('npm', ['test'], { cwd: HARNESS, stdio: 'inherit' }).status ?? 1,
  help() {
    console.log(helpText());
    return 0;
  },
};

export function main([command, ...args]) {
  // Also reached by a script of the project, which the hook does not see.
  if (process.env.RALPH_LOOP === '1') throw new Error('O tvk não pode ser usado de dentro de uma execução.');
  if (command === undefined) return runScript('menu.mjs', [], requireRoot());
  if (['-h', '--help'].includes(command)) return HANDLERS.help();
  if (Object.hasOwn(HANDLERS, command)) return HANDLERS[command](args);
  if (command.endsWith('.md')) return run([command, ...args]);
  throw new Error(`Comando desconhecido: ${command}\n\n${helpText()}`);
}

/** For the test that keeps the list and the handlers together. */
export const documentedCommands = () =>
  [...new Set(COMMANDS.map(([usage]) => usage.split(' ')[1]).filter(Boolean))];
export const handledCommands = () => Object.keys(HANDLERS);
