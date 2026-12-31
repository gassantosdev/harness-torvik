// `vik doctor`: what would stop a run, found before it spends quota. Never
// calls Claude and never shows the value of a variable.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { readArchitecture } from './architectures.mjs';
import { loadConfig } from './config.mjs';
import { detectProject } from './detect.mjs';
import { isApproved, isRoadmap } from './document.mjs';
import { findRemote } from './local-env.mjs';
import { listRecipients } from './recipients.mjs';
import { loadRoadmap } from './roadmap-index.mjs';
import { isDisabled, KEY_VARIABLE, notificationWarning, URL_VARIABLE } from './webhook.mjs';

const HOOK = path.resolve(import.meta.dirname, '../claude/hooks/pre-tool-use.mjs');
const error = (message) => ({ level: 'error', message });
const warning = (message) => ({ level: 'warning', message });

const readJson = (file) => {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
};
const succeeds = (command, args, root) => spawnSync(command, args, { cwd: root, stdio: 'ignore' }).status === 0;

function checkTools({ config }) {
  const agent = process.env.RALPH_AGENT_CMD || 'claude';
  const needed = ['git', 'bash', 'jq', 'timeout', 'sha256sum', 'npm', agent, ...(config.git.openPr ? ['gh'] : [])];
  return needed
    .filter((tool) => !succeeds('bash', ['-c', 'command -v "$1"', 'bash', tool]))
    .map((tool) => error(`Ferramenta ausente: ${tool}. Instale antes de rodar.`));
}

function checkGit({ root, config }) {
  if (!succeeds('git', ['rev-parse', '--verify', `${config.git.base}^{commit}`], root))
    return [error(`A branch base não existe: ${config.git.base}.`)];
  if (config.git.openPr && !succeeds('git', ['remote', 'get-url', 'origin'], root))
    return [error('git.openPr é true, mas o projeto não tem o remoto origin.')];
  return [];
}

/** "Bash(npm run lint:*)" → does it cover this command? */
function covers(rule, command) {
  const pattern = rule.match(/^Bash(?:\((.*)\))?$/);
  if (!pattern) return false;
  const text = pattern[1] ?? '*';
  const prefix = text.replace(/:\*$/, '*');
  const expression = prefix.split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*');
  return new RegExp(`^${expression}$`).test(command) || (text.endsWith(':*') && command === text.slice(0, -2));
}

const projectSettings = (root) =>
  ['settings.json', 'settings.local.json'].map((name) => [
    `.claude/${name}`,
    readJson(path.join(root, '.claude', name))?.permissions ?? {},
  ]);

/** The same hook that watches the agent, asked about each check. */
function hookReason(root, command, protect) {
  const { status, stderr } = spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify({ tool_name: 'Bash', tool_input: { command } }),
    encoding: 'utf8',
    env: { ...process.env, RALPH_LOOP: '1', CLAUDE_PROJECT_DIR: root, RALPH_PROTECT: JSON.stringify(protect) },
  });
  return status === 0 ? null : stderr.trim();
}

function checkCommands({ root, config }) {
  const { scripts = {} } = readJson(path.join(root, 'package.json')) ?? {};
  const settings = projectSettings(root);
  return config.checks.flatMap(({ name, run }) => {
    const reason = hookReason(root, run, config.protect);
    const denied = settings.find(([, { deny = [] }]) => deny.some((rule) => covers(rule, run)));
    const missing = [...run.matchAll(/(?:^|&&|;)\s*npm (?:run ([\w:.-]+)|(test)\b)/g)]
      .map(([, script, test]) => script ?? test)
      .filter((script) => !scripts[script]);
    return [
      ...(reason ? [error(`A checagem ${name} é um comando negado ao agente: ${run}. ${reason}`)] : []),
      ...(denied ? [error(`A checagem ${name} é um comando negado em ${denied[0]}: ${run}.`)] : []),
      ...missing.map((script) => error(`A checagem ${name} usa o script ${script}, que não existe no package.json.`)),
    ];
  });
}

function checkChecks({ root, config, detected }) {
  if (config.checks.length === 0 && detected.isEmpty) return [];
  if (config.checks.length === 0) return [warning('Nenhuma checagem configurada: só o revisor confere as fases.')];
  const commands = config.checks.map(({ run }) => run).join('\n');
  const forgotten = detected.checks.filter(({ run }) => !commands.includes(run.replace('npm run ', '')) && !commands.includes(run));
  return [
    ...forgotten.map(({ name, run }) => warning(`O projeto tem "${run}", que não está em checks (${name}).`)),
    ...(existsSync(path.join(root, 'node_modules')) ? [] : [warning('As dependências não estão instaladas. O primeiro `vik run` instala.')]),
  ];
}

function checkEnvironment({ root, config, detected }) {
  const { localEnv, blankEnv } = config.protect;
  const names = detected.databaseVariables.filter((name) => !localEnv.includes(name) && !blankEnv.includes(name));
  return [
    ...findRemote(localEnv, root, process.env).map((problem) => error(`${problem} (protect.localEnv).`)),
    ...findRemote(names, root, process.env).map((problem) =>
      error(`${problem}, e o agente poderia usar. Aponte para um banco local, ou ponha em protect.localEnv ou blankEnv.`),
    ),
  ];
}

function isTrusted(root) {
  const { projects = {} } = readJson(path.join(process.env.CLAUDE_CONFIG_DIR || homedir(), '.claude.json')) ?? {};
  for (let folder = root; ; folder = path.dirname(folder)) {
    if (projects[folder]?.hasTrustDialogAccepted) return true;
    if (folder === path.dirname(folder)) return false;
  }
}

function checkTrust({ root }) {
  if (isTrusted(root)) return [];
  const hasAllow = projectSettings(root).some(([, { allow = [] }]) => allow.length > 0);
  const effect = hasAllow ? ' As permissões do .claude do projeto não vão valer.' : '';
  return [warning(`A pasta não é confiável no Claude Code.${effect} Abra \`claude\` nela uma vez e aceite.`)];
}

function checkArchitecture({ root, config }) {
  try {
    readArchitecture(config.architecture, root);
    return [];
  } catch ({ message }) {
    return [error(message)];
  }
}

function checkDocuments({ root, config }) {
  const roadmap = path.join(root, config.tasks.roadmap);
  if (!isRoadmap(roadmap)) return [warning(`Ainda não há roadmap em ${config.tasks.roadmap}. Use \`vik refine\`.`)];
  try {
    return loadRoadmap(config.tasks.roadmap)
      .filter(({ doc }) => !isApproved(readFileSync(doc, 'utf8')))
      .map(({ doc }) => warning(`Sem a sua aprovação, não vai rodar: ${doc}.`));
  } catch ({ message }) {
    return [error(`Roadmap: ${message}`)];
  }
}

function checkNotifications({ root }) {
  if (isDisabled()) return [];
  const problem = notificationWarning();
  if (problem) return [warning(`${problem[0].toUpperCase()}${problem.slice(1)}`)];
  return listRecipients(root).length > 0 ? [] : [warning('Ninguém recebe os avisos deste projeto. Use `vik notify`.')];
}

/** They used to be read from there, and would now be a forgotten secret. */
function checkLeftovers({ root }) {
  return ['.env.local', '.env'].flatMap((name) => {
    const file = path.join(root, name);
    const text = existsSync(file) ? readFileSync(file, 'utf8') : '';
    const found = [URL_VARIABLE, KEY_VARIABLE].filter((variable) => new RegExp(`^\\s*(?:export\\s+)?${variable}\\s*=`, 'm').test(text));
    if (found.length === 0) return [];
    return [warning(`O ${name} define ${found.join(' e ')}, que o Torvik não lê mais do projeto. Apague de lá e use \`vik config\`.`)];
  });
}

const CHECKS = [checkTools, checkGit, checkArchitecture, checkCommands, checkChecks, checkEnvironment, checkTrust, checkNotifications, checkLeftovers, checkDocuments];

/** A file without permission stops one check, and the others still report. */
function runCheck(check, context) {
  try {
    return check(context);
  } catch (problem) {
    if (!problem.path) throw problem;
    return [error(`Não consegui ler ${path.relative(context.root, problem.path)}. Confira a permissão do arquivo.`)];
  }
}

export function diagnose(root) {
  let config;
  try {
    config = loadConfig(root);
  } catch ({ message }) {
    return [error(message)];
  }
  const context = { root, config, detected: detectProject(root) };
  const findings = CHECKS.flatMap((check) => runCheck(check, context));
  // Two checks may stop at the same file.
  return findings.filter(({ message }, index) => findings.findIndex((other) => other.message === message) === index);
}

/** Prints what was found. True when nothing stops a run. */
export function printReport(root) {
  const findings = diagnose(root);
  for (const { level, message } of findings) console.log(`${level === 'error' ? '❌' : '⚠️ '} ${message}`);
  const errors = findings.filter(({ level }) => level === 'error').length;
  if (errors > 0) console.log(`\n${errors === 1 ? '1 problema impede' : `${errors} problemas impedem`} a execução.`);
  else console.log('✅ Nada impede a execução.');
  return errors === 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = printReport(process.cwd()) ? 0 : 1;
