// The commands the agent may run, for an agent that ends the session when it
// meets one without permission: refused here, it reads why and goes on.
import path from 'node:path';

import { PROJECT_DIR } from './context.mjs';

/** They only read. The ones that search a whole folder skip what Git ignores, such as .env. */
export const READ_ONLY = ['ls', 'cat', 'head', 'tail', 'wc', 'grep', 'rg', 'pwd', 'cd', 'diff', 'git grep', 'git show', 'git ls-files', 'git blame'];

const wordsOf = (text) => text.trim().split(/\s+/);
/** What is inside quotes never separates commands. Keeps the length. */
const hideQuoted = (text) => text.replace(/"(?:\\.|[^"\\])*"|'[^']*'/g, (quoted) => quoted[0] + '_'.repeat(quoted.length - 2) + quoted[0]);

export function splitCommands(text) {
  const hidden = hideQuoted(text);
  const commands = [];
  let start = 0;
  for (const { 0: separator, index } of hidden.matchAll(/&&|\|\||[;|\n&]/g)) {
    commands.push(text.slice(start, index));
    start = index + separator.length;
  }
  return [...commands, text.slice(start)].map((command) => command.trim()).filter(Boolean);
}

const startsWith = (words, entry) => wordsOf(entry).every((word, index) => words[index] === word);

function leavesProject(words) {
  // Git stays in the repository by itself.
  if (words[0] === 'git') return false;
  const targets = words.slice(1).filter((word) => !word.startsWith('-'));
  // The first one is the text to look for.
  if (['grep', 'rg'].includes(words[0])) targets.shift();
  return targets.some((word) => {
    const target = word.replace(/["']/g, '');
    if (target === '/dev/null') return false;
    return /^~|^\$/.test(target) || path.relative(PROJECT_DIR, path.resolve(PROJECT_DIR, target)).startsWith('..');
  });
}

/** These options start another program. */
const runsProgram = (words) =>
  (words[0] === 'rg' && words.some((word) => /^--(pre|hostname-bin)/.test(word))) ||
  (words[0] === 'git' && words.some((word) => /^(-O|--open-files-in-pager|--ext-diff|--textconv)/.test(word)));

/** `grep -r` and `cat .*` would read the .env without naming it. */
function readsHidden(words) {
  const [program, ...args] = words[0] === 'git' ? [words.slice(0, 2).join(' '), ...words.slice(2)] : words;
  const flags = args.filter((word) => word.startsWith('-'));
  if (args.some((word) => /(^|\/)\.[^/]*[*?[{]/.test(word))) return true;
  if (program === 'grep') return flags.some((flag) => /^-[a-zA-Z]*[rR]|^--(dereference-)?recursive|^--directories/.test(flag));
  if (program === 'rg') return flags.some((flag) => /^-[a-zA-Z]*[u.]|^--(hidden|no-ignore|unrestricted)/.test(flag));
  return program === 'git grep' && flags.some((flag) => /^--no-(index|exclude-standard)/.test(flag));
}

/** "npm audit*--force*" → does it cover this command? */
const matches = (pattern, command) =>
  new RegExp(`^${pattern.split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`).test(command);

/** Why the command is not allowed, or null. `allowed` are the first words of each one; `denied` may have *. */
export function reasonNotAllowed(command, allowed, denied = []) {
  // A check of the project may have any form.
  if (allowed.includes(command.trim())) return null;
  // Inside double quotes the shell still runs them.
  if (/\$\(|`|<\(|>\(/.test(command.replace(/'[^']*'/g, ''))) return 'comando dentro de outro comando não é permitido. Rode cada um sozinho.';
  const text = command.replace(/\s*(?:[12&]?>\s*\/dev\/null|2>&1)(?=\s|$|[;|&])/g, '');
  if (/[<>]/.test(hideQuoted(text))) return 'redirecionamento não é permitido. Para gravar, use a ferramenta de escrita.';
  for (const part of splitCommands(text)) {
    const words = wordsOf(part);
    if (denied.some((pattern) => matches(pattern, words.join(' ')))) return `"${words.join(' ')}" é proibido no loop.`;
    const isReading = READ_ONLY.some((entry) => startsWith(words, entry));
    if (!isReading && !allowed.some((entry) => startsWith(words, entry))) return `"${words.slice(0, 3).join(' ')}" não está entre os comandos permitidos. Não contorne: siga sem ele ou reporte.`;
    if (isReading && runsProgram(words)) return 'esta opção executa outro programa.';
    if (isReading && leavesProject(words)) return 'no loop, só arquivos do repositório.';
    if (isReading && readsHidden(words)) return 'esta busca lê arquivos ignorados pelo Git. Use `git grep --untracked -n <texto>`.';
  }
  return null;
}
