// `tvk doctor`: what would stop a run, found before it spends quota. Never
// calls Claude and never shows the value of a variable.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { reportSettings } from './applied-settings.mjs';
import { readArchitecture } from './architectures.mjs';
import { loadConfig, toEnvironment } from './config.mjs';
import { detectProject } from './detect.mjs';
import { findRemote } from './local-env.mjs';
import { blocker, checkDocker, checkDocuments, checkExample, checkGithub, note, printFindings, usesDocker } from './pending.mjs';
import { listRecipients } from './recipients.mjs';
import { isDisabled, KEY_VARIABLE, notificationWarning, URL_VARIABLE } from './webhook.mjs';

const HOOK = path.resolve(import.meta.dirname, '../claude/hooks/pre-tool-use.mjs');

const readJson = (file) => {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
};
const succeeds = (command, args, root) => spawnSync(command, args, { cwd: root, stdio: 'ignore' }).status === 0;
const hasTool = (tool) => succeeds('bash', ['-c', 'command -v "$1"', 'bash', tool]);

function checkTools({ config }) {
  const agent = process.env.RALPH_AGENT_CMD || 'claude';
  const needed = ['git', 'bash', 'jq', 'timeout', 'sha256sum', 'npm', agent, ...(config.git.openPr ? ['gh'] : []), ...(usesDocker(config) ? ['docker'] : [])];
  return needed
    .filter((tool) => !hasTool(tool))
    .map((tool) => blocker(`Ferramenta ausente: ${tool}. Instale antes de rodar.`));
}

function checkGit({ root, config }) {
  if (!succeeds('git', ['rev-parse', '--verify', `${config.git.base}^{commit}`], root))
    return [blocker(`A branch base não existe: ${config.git.base}. Crie a branch ou corrija no \`tvk config\`.`)];
  if (config.git.openPr && !succeeds('git', ['remote', 'get-url', 'origin'], root))
    return [blocker('A execução abre PR, mas o projeto não tem o remoto origin. Crie com `git remote add origin <endereço>`.')];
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
      ...(reason ? [blocker(`A checagem ${name} é um comando negado ao agente: ${run}. ${reason}`)] : []),
      ...(denied ? [blocker(`A checagem ${name} é um comando negado em ${denied[0]}: ${run}.`)] : []),
      ...missing.map((script) => blocker(`A checagem ${name} usa o script ${script}, que não existe no package.json.`)),
    ];
  });
}

function checkChecks({ root, config, detected }) {
  if (config.checks.length === 0 && detected.isEmpty) return [];
  if (config.checks.length === 0) return [note('Nenhuma checagem configurada: só o revisor confere as fases.')];
  const commands = config.checks.map(({ run }) => run).join('\n');
  const forgotten = detected.checks.filter(({ run }) => !commands.includes(run.replace('npm run ', '')) && !commands.includes(run));
  return [
    ...forgotten.map(({ name, run }) => note(`O projeto tem "${run}", que não está em checks (${name}).`)),
    ...(existsSync(path.join(root, 'node_modules')) ? [] : [note('As dependências não estão instaladas. O primeiro `tvk run` instala.')]),
  ];
}

function checkEnvironment({ root, config, detected }) {
  const { localEnv, blankEnv } = config.protect;
  const names = detected.databaseVariables.filter((name) => !localEnv.includes(name) && !blankEnv.includes(name));
  return [
    ...findRemote(localEnv, root, process.env).map((problem) => blocker(`${problem} (protect.localEnv).`)),
    ...findRemote(names, root, process.env).map((problem) =>
      blocker(`${problem}, e o agente poderia usar. Aponte para um banco local, ou ponha em protect.localEnv ou blankEnv.`),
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
  return [note(`A pasta não é confiável no Claude Code.${effect} Abra \`claude\` nela uma vez e aceite.`)];
}

function checkArchitecture({ root, config }) {
  try {
    readArchitecture(config.architecture, root);
    return [];
  } catch ({ message }) {
    return [blocker(message)];
  }
}

function checkNotifications({ root }) {
  if (isDisabled()) return [];
  const problem = notificationWarning();
  if (problem) return [note(`${problem[0].toUpperCase()}${problem.slice(1)}`)];
  const recipients = listRecipients(root);
  if (recipients.length === 0) return [note('Ninguém recebe os avisos deste projeto. Use `tvk notify`.')];
  if (recipients.some(({ isEnabled }) => isEnabled)) return [];
  return [note('Todos os destinatários dos avisos estão desligados. Use `tvk notify` para religar.')];
}

/** They used to be read from there, and would now be a forgotten secret. */
function checkLeftovers({ root }) {
  return ['.env.local', '.env'].flatMap((name) => {
    const file = path.join(root, name);
    const text = existsSync(file) ? readFileSync(file, 'utf8') : '';
    const found = [URL_VARIABLE, KEY_VARIABLE].filter((variable) => new RegExp(`^\\s*(?:export\\s+)?${variable}\\s*=`, 'm').test(text));
    if (found.length === 0) return [];
    return [note(`O ${name} define ${found.join(' e ')}, que o Torvik não lê mais do projeto. Apague de lá e use \`tvk config\`.`)];
  });
}

const CHECKS = [checkTools, checkGit, checkGithub, checkDocker, checkArchitecture, checkCommands, checkChecks, checkEnvironment, checkTrust, checkNotifications, checkLeftovers, checkDocuments, checkExample];

/** A file without permission stops one check, and the others still report. */
function runCheck(check, context) {
  try {
    return check(context);
  } catch (problem) {
    if (!problem.path) throw problem;
    return [blocker(`Não consegui ler ${path.relative(context.root, problem.path)}. Confira a permissão do arquivo.`)];
  }
}

/** What this run will use: the options of the command win over the file. */
function contextOf(root, { document, openPr = false, env = {} }) {
  const config = loadConfig(root);
  const settings = toEnvironment(config, { ...process.env, ...env });
  const git = {
    ...config.git,
    base: settings.RALPH_BASE_BRANCH,
    branch: settings.RALPH_BRANCH_FORMAT,
    openPr: openPr || settings.RALPH_OPEN_PR === '1',
  };
  return { root, config: { ...config, git }, detected: detectProject(root), document: document ?? settings.RALPH_ROADMAP, hasTool };
}

/** From the root of the project. `options` are the ones of the run, when there is one. */
export function diagnose(root, options = {}) {
  let context;
  try {
    context = contextOf(root, options);
  } catch ({ message }) {
    return [blocker(message)];
  }
  const findings = CHECKS.flatMap((check) => runCheck(check, context));
  // Two checks may stop at the same file.
  return findings.filter(({ message }, index) => findings.findIndex((other) => other.message === message) === index);
}

/** Prints what was found. True when nothing stops a run. */
export function printReport(root) {
  const findings = diagnose(root);
  printFindings(findings);
  const count = findings.filter(({ level }) => level === 'blocker').length;
  if (count > 0) console.log(`${count === 1 ? '1 problema impede' : `${count} problemas impedem`} a execução.`);
  else if (findings.some(({ leavesOthers }) => leavesOthers === false)) console.log('Nada para rodar antes da sua aprovação.');
  else console.log('✅ Nada impede a execução.');
  return count === 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const isReady = printReport(process.cwd());
  await reportSettings(process.cwd(), isReady);
  process.exitCode = isReady ? 0 : 1;
}
