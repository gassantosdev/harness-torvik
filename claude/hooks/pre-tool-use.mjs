// PreToolUse: blocks destructive commands and secret access. Exit 2 blocks the call.
// Text matching catches common mistakes, not someone determined to bypass it.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

import { isApproved, parseList, parseSpec } from '../../core/deps.mjs';
import { runsFullSuite } from '../../core/full-suite.mjs';

const IS_LOOP = process.env.RALPH_LOOP === '1';
const PROJECT_DIR = process.env.CLAUDE_PROJECT_DIR ?? process.cwd();
const APPROVED_DEPS = parseList(process.env.RALPH_DEPS);
const REMOVABLE_DEPS = parseList(process.env.RALPH_DEPS_REMOVE);
/** Checks that only the loop runs in full, after the review of the last phase. */
const FINAL_CHECKS = JSON.parse(process.env.RALPH_FINAL_CHECKS || '[]');
const HARNESS_DIR = path.resolve(import.meta.dirname, '../..');
// The installation and the database: no phase needs them, so the agent may not
// even mention them in a command.
const OUTSIDE_PATHS = [
  ...(HARNESS_DIR === path.resolve(PROJECT_DIR) ? [] : [HARNESS_DIR]),
  path.join(process.env.XDG_DATA_HOME || path.join(homedir(), '.local/share'), 'torvik'),
  path.join(process.env.XDG_CONFIG_HOME || path.join(homedir(), '.config'), 'torvik'),
];
const GENERATED_DIRS = ['dist', 'coverage', '.next', 'test-results', 'playwright-report'];
// The harness tests and the design are protected too: the loop must not change
// its own grade nor the reference it is compared with.
const HARNESS_PATHS = [
  '.claude/',
  '.harness/',
  '.ralph/',
  'CLAUDE.md',
  'AGENTS.md',
  'torvik.config.json',
];

function block(reason) {
  process.stderr.write(`Bloqueado pelo harness: ${reason}\n`);
  process.exit(2);
}

/** New files may be added there, but the ones in Git stay as they are. */
const APPEND_ONLY = ['prisma/migrations', 'supabase/migrations'];

/** What torvik.config.json adds to the rules below, as read when the loop started. */
function readProtection() {
  const { paths = [], appendOnly = [], commands = [] } = JSON.parse(process.env.RALPH_PROTECT || '{}');
  const clean = (entry) => path.normalize(entry).replace(/\/+$/, '');
  return {
    paths: paths.map(clean),
    appendOnly: [...APPEND_ONLY, ...appendOnly.map(clean)],
    commands: commands.map((entry) => entry.trim().split(/\s+/)),
  };
}

function isSecretFile(filePath) {
  const name = path.basename(filePath);
  return /^\.env(\..+)?$/.test(name) && name !== '.env.example';
}

function isProtectedPath(relativePath) {
  const phasesDoc = process.env.RALPH_PHASES_DOC;
  if (phasesDoc && relativePath === path.normalize(phasesDoc)) return true;
  const roadmap = process.env.RALPH_ROADMAP;
  if (roadmap && relativePath === path.normalize(roadmap)) return true;
  return HARNESS_PATHS.some((entry) =>
    entry.endsWith('/') ? relativePath.startsWith(entry) : relativePath === entry,
  );
}

const isInside = (relativePath, entry) =>
  entry === '.' || relativePath === entry || relativePath.startsWith(`${entry}/`);

function isTracked(relativePath) {
  const files = execFileSync('git', ['--literal-pathspecs', 'ls-files', '--', relativePath], {
    cwd: PROJECT_DIR,
    encoding: 'utf8',
  });
  return files.trim() !== '';
}

function checkFile(toolName, filePath, protection) {
  if (!filePath) return;
  if (isSecretFile(filePath)) block('o arquivo .env não pode ser lido nem alterado.');
  if (!IS_LOOP) return;

  const relativePath = path.relative(PROJECT_DIR, path.resolve(PROJECT_DIR, filePath));
  if (relativePath.startsWith('..')) block('no loop, só arquivos do repositório.');
  const isWrite = ['Edit', 'Write', 'NotebookEdit'].includes(toolName);
  if (isWrite && isProtectedPath(relativePath)) {
    block('no loop, o harness e o documento de fases não podem ser alterados.');
  }
  const entry = isWrite && protection.paths.find((item) => isInside(relativePath, item));
  if (entry) block(`${entry} é protegido pela configuração do projeto.`);
  if (
    isWrite &&
    protection.appendOnly.some((item) => isInside(relativePath, item)) &&
    isTracked(relativePath)
  ) {
    block(`${relativePath} já existe e não pode mudar. Crie um arquivo novo.`);
  }
}

function currentBranch() {
  try {
    return execFileSync('git', ['branch', '--show-current'], {
      cwd: PROJECT_DIR,
      encoding: 'utf8',
    }).trim();
  } catch {
    return '';
  }
}

function checkRemove(segment) {
  const words = segment.split(/\s+/);
  const start = words.indexOf('rm');
  if (start === -1) return;
  const args = words.slice(start + 1);
  const flags = args.filter((arg) => arg.startsWith('-')).join(' ');
  const isRecursive = /(^|\s)-[a-zA-Z]*[rR]|--recursive/.test(flags);
  const isForced = /(^|\s)-[a-zA-Z]*f|--force/.test(flags);
  if (!isRecursive || !isForced) return;

  const targets = args
    .filter((arg) => !arg.startsWith('-'))
    .map((arg) => arg.replace(/["']/g, '').replace(/^\.\//, '').replace(/\/+$/, ''));
  const onlyGenerated = targets.every(
    (target) =>
      !target.includes('..') &&
      GENERATED_DIRS.some((dir) => target === dir || target.startsWith(`${dir}/`)),
  );
  if (!onlyGenerated) block(`rm -rf só é permitido em ${GENERATED_DIRS.join(', ')}.`);
}

function checkGit(segment) {
  const match = segment.match(/\bgit\b(?:\s+-[cC]\s+\S+|\s+--\S+)*\s+([a-z-]+)(.*)$/);
  if (!match) return;
  const [, subcommand, rest] = match;

  if (subcommand === 'reset' && /--hard\b/.test(rest)) block('git reset --hard.');
  if (subcommand === 'clean') block('git clean apaga arquivos não versionados.');
  if (['checkout', 'restore'].includes(subcommand) && /(^|\s)\.(\s|$)/.test(rest)) {
    block(`git ${subcommand} . descarta todas as mudanças.`);
  }
  if (subcommand === 'push') {
    if (/(\s--force\b|\s--force-with-lease\b|\s-[a-zA-Z]*f\b|\s\+\S)/.test(rest)) {
      block('git push --force.');
    }
    const namesMain = /(\s|:)(refs\/heads\/)?main(\s|$)/.test(rest);
    const hasRefspec = rest.trim().split(/\s+/).filter((word) => word && !word.startsWith('-')).length > 1;
    if (namesMain || (!hasRefspec && currentBranch() === 'main')) block('push na main.');
  }
  if (subcommand === 'merge' && currentBranch() === 'main') block('merge na main.');
  if (subcommand === 'add' && /(\s-\w*f|--force\b|\.harness|\.claude|\.ralph)/.test(rest)) {
    block('o harness é local e não vai para o Git.');
  }
  if (IS_LOOP && ['commit', 'push'].includes(subcommand)) {
    block('no loop, commit e push são feitos pelo Torvik.');
  }
}

function checkInstall(segment) {
  if (/\bnpx\s+(-y|--yes)\b/.test(segment)) block('no loop, npx não baixa pacote novo.');
  const match = segment.match(/\b(?:npm\s+(?:install|i|add)|(?:pnpm|yarn|bun)\s+add)\b(.*)$/);
  if (!match) return;
  // They hide the peer conflicts that an upgrade has to solve.
  if (/(^|\s)(--force|-f|--legacy-peer-deps)(\s|=|$)/.test(match[1])) {
    block('instalar com --force ou --legacy-peer-deps. Resolva o conflito de versões ou reporte.');
  }
  const unapproved = packagesIn(match[1]).filter((spec) => !isApproved(parseSpec(spec), APPROVED_DEPS));
  if (unapproved.length > 0) {
    block(
      `lib ou versão fora da lista aprovada da fase: ${unapproved.join(', ')}. ` +
        `Aprovadas: ${APPROVED_DEPS.join(', ') || 'nenhuma'}. Informe a versão, como next@16.`,
    );
  }
}

function packagesIn(text) {
  return text
    .split(/\s+/)
    .map((word) => word.replace(/["']/g, ''))
    .filter((word) => word && !word.startsWith('-') && !/^\d?>/.test(word));
}

function checkUninstall(segment) {
  const match = segment.match(/\bnpm\s+(?:uninstall|remove|rm|un)\b(.*)$/);
  if (!match) return;
  const unapproved = packagesIn(match[1]).filter((name) => !REMOVABLE_DEPS.includes(name));
  if (unapproved.length > 0) block(`remoção não aprovada na fase: ${unapproved.join(', ')}.`);
}

/** `npx prisma@6` and `node_modules/.bin/prisma` are both `prisma`. */
const programName = (word) => path.basename(word).replace(/(?<=.)@.*$/, '');

/** The words may come after others, as in `sudo` or `bash -c`. */
function checkProtectedCommands(segment, commands) {
  const words = segment.replace(/["'`()]/g, ' ').trim().split(/\s+/);
  const isAt = (start, entry) =>
    entry.every((word, index) => {
      const found = words[start + index];
      return found === word || (index === 0 && found && programName(found) === word);
    });
  const entry = commands.find((item) => words.some((_, start) => isAt(start, item)));
  if (entry) block(`"${entry.join(' ')}" é proibido pela configuração do projeto.`);
}

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function checkProtectedWrites(segment, paths) {
  const root = escapeRegExp(`${PROJECT_DIR}/`);
  const entry = paths.find((item) =>
    new RegExp(
      `(>|\\b(tee|mv|cp|rm|chmod|sed\\s+-i)\\b).*?(?<=[\\s'"=>])(\\./|${root})?${escapeRegExp(item)}(?=$|[\\s/'"])`,
    ).test(segment),
  );
  if (entry) block(`${entry} é protegido pela configuração do projeto.`);
}

/** Follows `cd`, so that a relative path is read from the right folder. */
function checkOutsidePaths(segments) {
  let folder = PROJECT_DIR;
  for (const segment of segments) {
    const targets = segment
      .replace(/\$\{?HOME\}?/g, homedir())
      .split(/[\s"'`=<>()]+/)
      .filter(Boolean)
      .map((word) => path.resolve(folder, word.replace(/^~(?=\/|$)/, homedir())));
    if (targets.some((target) => OUTSIDE_PATHS.some((entry) => isInside(target, entry)))) {
      block('no loop, a instalação e os dados do Torvik não podem ser usados.');
    }
    if (/^cd\s/.test(segment) && targets[1]) folder = targets[1];
  }
}

/** The agent must not stop, pause or start the execution it is part of. */
function checkOwnCommand(segment) {
  const program = /^(?:\S+=\S*\s+)*(?:(?:npx|exec|command|nohup|env)\s+)*(?:(?:ba|z)?sh\s+-c\s+)?["']?(?:\S*\/)?(?:tvk|torvik|vik)(?=["'\s]|$)/;
  if (program.test(segment)) block('no loop, o comando tvk é só do usuário.');
}

function checkCommand(command, protection) {
  // Commit messages may mention blocked words without running them.
  const text = command.replace(/(\s(?:-m|--message)[\s=]+)("[^"]*"|'[^']*')/g, '$1MSG');

  // Passing .env to a process is allowed; reading or printing it is not.
  const withoutEnvFileFlag = text.replace(/--env-file(-if-exists)?[\s=]+(\S*\/)?\.env\b/g, '');
  if (/(^|[\s/='"<>])\.env(?!\.example)(\.[\w-]+)?(?=$|[\s'";|&<>)*])/m.test(withoutEnvFileFlag)) {
    block('o .env não pode ser lido, exibido nem alterado.');
  }
  if (/\b(psql|db\s+execute)\b/.test(text) && /\b(drop\s+(table|database|schema)|truncate|delete\s+from)\b/i.test(text)) {
    block('apagar dados, tabela, schema ou banco.');
  }

  const segments = text.split(/&&|\|\||[;|\n]/).map((part) => part.trim());
  if (IS_LOOP) checkOutsidePaths(segments);
  for (const segment of segments) {
    // Supabase, Sanity and Vercel are linked to production: the user runs these.
    if (/^(?:\S+=\S*\s+)*(?:npx\s+(?:-\S+\s+)*)?supabase\b.*\b(db\s+(push|reset)|migration\s+(up|repair|down)|link|config\s+push)\b/.test(segment)) {
      block('o comando altera o Supabase de produção.');
    }
    if (/\bnpm\s+run\s+db:push\b/.test(segment)) block('npm run db:push altera o Supabase de produção.');
    if (/^(?:\S+=\S*\s+)*(?:npx\s+(?:-\S+\s+)*|npm\s+run\s+)?sanity\s.*\b(deploy|undeploy|delete|import|create|migration\s+run)\b/.test(segment)) {
      block('o comando altera o Sanity de produção.');
    }
    if (/^(?:\S+=\S*\s+)*(?:npx\s+(?:-\S+\s+)*)?vercel\b(?!\s+(ls|list|inspect|logs|whoami|--version)\b)/.test(segment)) {
      block('deploy e configuração da Vercel são feitos pelo usuário.');
    }
    if (/\bprisma\b.*\bmigrate\s+reset\b/.test(segment)) block('prisma migrate reset apaga o banco.');
    if (/\bprisma\b.*\bdb\s+push\b.*(--accept-data-loss|--force-reset)/.test(segment)) {
      block('prisma db push com perda de dados.');
    }
    if (/\bdocker[\s-]compose\b.*\bdown\b.*(\s-\w*v\b|--volumes\b)/.test(segment)) {
      block('docker compose down -v apaga os volumes.');
    }
    if (/^(printenv\b|env$)/.test(segment) || /\bdocker[\s-]compose\b.*\bconfig\b/.test(segment)) {
      block('o comando exibe variáveis de ambiente.');
    }
    if (/\bgh\s+pr\s+merge\b/.test(segment)) block('merge de PR.');

    checkRemove(segment);
    checkGit(segment);

    if (IS_LOOP) {
      if (/\bsudo\b/.test(segment)) block('sudo não é permitido no loop.');
      if (/\bgh\s+pr\s+create\b/.test(segment)) block('no loop, o PR é aberto pelo Torvik.');
      if (/(>|\btee\b|\bsed\s+-i|\bmv\b|\bcp\b|\brm\b|\bchmod\b).*(\.claude\/|\.harness\/|\.ralph\/|CLAUDE\.md|AGENTS\.md|torvik\.config\.json)/.test(segment)) {
        block('no loop, o harness não pode ser alterado.');
      }
      checkOwnCommand(segment);
      if (runsFullSuite(segment, FINAL_CHECKS, PROJECT_DIR)) {
        block('o Torvik roda esta checagem inteira no fim da funcionalidade. Agora, informe só os arquivos de teste que você criou ou mudou.');
      }
      checkProtectedCommands(segment, protection.commands);
      checkProtectedWrites(segment, protection.paths);
      checkInstall(segment);
      checkUninstall(segment);
    }
  }
}

try {
  const { tool_name: toolName, tool_input: input = {} } = JSON.parse(readFileSync(0, 'utf8'));
  const protection = readProtection();
  if (toolName === 'Bash') checkCommand(input.command ?? '', protection);
  else checkFile(toolName, input.file_path ?? input.notebook_path ?? input.path, protection);
} catch (error) {
  // Fail closed: a broken check must not let the call through.
  block(`falha ao analisar a chamada (${error.message}).`);
}
