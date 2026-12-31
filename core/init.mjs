// `vik init`: looks at the project, asks what it cannot know and writes
// torvik.config.json. Nothing is written before the last answer.
//
// Usage (called by cli.mjs only):
//   node core/init.mjs [--full]
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { askQuestion, isAsked, QUESTIONS, showValue, suggestionOf, valueAt, withValue } from './config-questions.mjs';
import { CONFIG_FILE, parseConfig } from './config.mjs';
import { detectProject, suggestSkills } from './detect.mjs';
import { printReport } from './doctor.mjs';
import { describeFindings } from './findings.mjs';
import { register } from './notify.mjs';
import { Cancelled, isYes, isYesNo, openTerminal } from './terminal.mjs';
import { askWebhook } from './webhook-settings.mjs';

const BASE_DIR = path.resolve(import.meta.dirname, '../presets/base');
const GITIGNORE = ['node_modules/', 'dist/', '.next/', 'coverage/', '*.tsbuildinfo', 'next-env.d.ts', '.env', '.env.*', '!.env.example', '*.log', ''].join('\n');
const isFull = process.argv.includes('--full');
const root = process.cwd();

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const succeeds = (...args) => {
  try {
    git(...args);
    return true;
  } catch {
    return false;
  }
};

function refuse(detected) {
  if (existsSync(CONFIG_FILE)) throw new Error(`Este projeto já tem o ${CONFIG_FILE}. Use \`vik config\` para alterar.`);
  if (detected.manager !== 'npm')
    throw new Error(`Este projeto usa ${detected.manager}. Por enquanto, o Torvik só funciona com npm.`);
  if (!detected.hasManifest && !detected.isEmpty)
    throw new Error('Não há package.json nesta pasta. O Torvik funciona com projetos NestJS e Next.js.');
}

function describe(detected) {
  console.log(`Projeto: ${root}\n`);
  for (const line of describeFindings(detected)) console.log(line);
  if (detected.isEmpty) console.log('A pasta está vazia: a primeira funcionalidade do roadmap vai criar a base do projeto.');
  else if (detected.checks.length === 0) console.log('Não achei comandos de checagem no package.json.');
  console.log('');
}

/** Answers what the quick mode does not ask with what was found. */
async function askAll(ask, detected) {
  let config = { version: 1, projectId: randomUUID().slice(0, 8), preset: detected.preset ?? undefined, checks: [] };
  for (const question of QUESTIONS) {
    // The commands of an empty project do not exist yet.
    if (detected.isEmpty && ['checks', 'setup'].includes(question.where[0])) continue;
    const suggestion = suggestionOf(question, detected, config);
    if (isAsked(question, detected, isFull)) {
      // An empty list there means "not answered yet".
      const from = question.where[0] === 'checks' ? { ...config, checks: undefined } : config;
      config = await askQuestion(ask, question, from, detected, suggestion);
    } else if (suggestion !== undefined && suggestion !== null && suggestion.length > 0) {
      config = withValue(config, question.where, suggestion);
    }
  }
  for (const name of ['architecture', 'name']) if (config[name] === null) delete config[name];
  return config;
}

function writeBase(config) {
  const roadmap = config.tasks.roadmap;
  const folder = path.dirname(roadmap);
  mkdirSync(folder, { recursive: true });
  const files = [
    [roadmap, 'roadmap.md'],
    [path.join(folder, 'fases-base.md'), `${config.preset}.md`],
  ];
  const written = files.filter(([file]) => !existsSync(file));
  for (const [file, source] of written)
    writeFileSync(file, readFileSync(path.join(BASE_DIR, source), 'utf8').replace('__PROJECT__', path.basename(root)));
  if (!existsSync('.gitignore')) {
    writeFileSync('.gitignore', GITIGNORE);
    written.push(['.gitignore']);
  }
  return written.map(([file]) => file);
}

/** The loop needs a commit to start from. */
function commitBase(config, files) {
  if (succeeds('rev-parse', '--verify', 'HEAD')) return false;
  const isLocal = valueAt(config, ['git', 'visible']) === false;
  git('add', '--', ...(isLocal ? ['.gitignore'] : files));
  git('commit', '-q', '-m', 'chore: initial commit');
  return true;
}

/** After everything is written: giving up here undoes nothing. */
async function offerNotifications(terminal) {
  try {
    if (isYes(await terminal.ask('Receber avisos por Discord, Telegram ou WhatsApp? (s/n)', 'n', isYesNo))) {
      await askWebhook(terminal);
      await register(terminal.ask, root);
    }
  } catch (error) {
    if (!(error instanceof Cancelled)) throw error;
  }
  console.log('');
}

async function main() {
  const detected = detectProject(root);
  refuse(detected);
  const hasGit = succeeds('rev-parse', '--git-dir');
  const hasCommit = hasGit && succeeds('rev-parse', '--verify', 'HEAD');
  if (!hasCommit && !detected.isEmpty) throw new Error('O projeto precisa estar no Git, com pelo menos um commit.');
  if (!hasCommit && !succeeds('config', 'user.email'))
    throw new Error('Configure o seu nome e e-mail no Git antes: git config --global user.name e user.email.');

  describe(detected);
  console.log('Enter aceita a resposta entre colchetes. Ctrl+C cancela, e nada é gravado.\n');
  const terminal = openTerminal();
  const config = await askAll(terminal.ask, detected);
  parseConfig(JSON.stringify(config));

  console.log(`\nVai para o ${CONFIG_FILE}:`);
  for (const question of QUESTIONS) console.log(`  ${question.name.padEnd(24)} ${showValue(question, config)}`);
  if (!hasCommit) console.log(`\nTambém vou ${hasGit ? '' : 'criar o repositório Git e '}fazer o primeiro commit.`);
  if (!isYes(await terminal.ask('\nGravar? (s/n)', 's', isYesNo))) throw new Cancelled('Cancelado.');

  if (!hasGit) git('init', '-q', '-b', config.git?.base ?? 'main');
  writeFileSync(CONFIG_FILE, `${JSON.stringify(config, null, 2)}\n`);
  const files = [CONFIG_FILE, ...(detected.isEmpty ? writeBase(config) : [])];
  const isCommitted = !hasCommit && commitBase(config, files);
  console.log(`\nGravado: ${files.join(', ')}${isCommitted ? ' (com o primeiro commit)' : ''}\n`);

  const skills = suggestSkills(config.preset, detected.skills);
  if (skills.length > 0)
    console.log(`Skills suas que combinam com o projeto: ${skills.join(', ')}.\nPara o agente usar, copie de ~/.claude/skills para .claude/skills.\n`);
  await offerNotifications(terminal);
  printReport(root);
  console.log('\nPróximo passo:');
  if (detected.isEmpty) console.log('  Confira o fases-base.md e aprove com "**Status:** aprovada" no topo.');
  console.log('  `vik refine` escreve o roadmap e as fases com você, e `vik run` executa.');
  if (!isCommitted && valueAt(config, ['git', 'visible']) !== false) console.log('  Commite os arquivos novos antes de rodar.');
}

try {
  await main();
  process.exit(0);
} catch (error) {
  if (error instanceof Cancelled) console.log('\nCancelado. Nada foi gravado.');
  else console.error(error.message);
  process.exit(1);
}
