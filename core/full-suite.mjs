// Tells a whole run of the slow checks from a run of some files. The loop runs
// the whole one once, at the end of the feature.
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

/** They choose tests, or run none. */
const SELECTING = /^(-g|-t|--grep|--last-failed|--only-changed|--onlyChanged|--testNamePattern|--testPathPatterns?|--list|--help)(=|$)/;
/** The next word is their value, and not a file. */
const WITH_VALUE = ['--project', '--reporter', '--workers', '-j', '--retries', '--config', '-c', '--timeout', '--output'];

const lastCommand = (text) => text.split(/&&|\|\||[;|\n]/).at(-1).trim();

function wordsOf(segment) {
  const text = segment.split(/\s\d?>/)[0].replace(/["']/g, '').replace(/&\s*$/, '').trim();
  return text
    .replace(/^(\S+=\S*\s+)*(timeout\s+(-\S+\s+)*\S+\s+)?(\S+=\S*\s+)*(npx\s+(-\S+\s+)*)?/, '')
    .split(/\s+/)
    .filter(Boolean);
}

/** `npm run test:e2e` and the command behind it in package.json. */
function formsOf(check, root) {
  const command = lastCommand(check);
  const [, name] = command.match(/^npm\s+(?:run\s+)?(\S+)$/) ?? [];
  const manifest = path.join(root, 'package.json');
  const script = name && existsSync(manifest) ? JSON.parse(readFileSync(manifest, 'utf8')).scripts?.[name] : null;
  return [command, ...(script ? [lastCommand(script)] : [])].map(wordsOf);
}

const isTopFolder = (word, root) => {
  const target = path.normalize(word).replace(/\/$/, '');
  return !target.includes('/') && existsSync(path.join(root, target)) && statSync(path.join(root, target)).isDirectory();
};

const selectsTests = (args, root) =>
  args.some((word, index) => {
    if (word.startsWith('-')) return SELECTING.test(word);
    return !WITH_VALUE.includes(args[index - 1]) && !isTopFolder(word, root);
  });

/** `checks` are the commands of the configuration. */
export function runsFullSuite(segment, checks, root) {
  const words = wordsOf(segment);
  return checks
    .flatMap((check) => formsOf(check, root))
    .some((form) => form.length > 0 && form.every((word, index) => words[index] === word) && !selectsTests(words.slice(form.length), root));
}
