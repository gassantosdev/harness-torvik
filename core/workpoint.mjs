// The unfinished code of a phase, kept in Git as a commit outside every branch.
// Files that Git ignores, such as .env, never enter it.
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, rmSync } from 'node:fs';

// Not the user: this commit is never pushed nor merged.
const IDENTITY = ['-c', 'user.name=Torvik', '-c', 'user.email=torvik@localhost'];

export function git(args, env = {}) {
  return execFileSync('git', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, ...env },
  }).trim();
}

export function tryGit(...args) {
  try {
    return git(args);
  } catch {
    return null;
  }
}

export const isDirty = () => git(['status', '--porcelain']) !== '';
export const treeOf = (ref) => git(['rev-parse', `${ref}^{tree}`]);
export const parentOf = (ref) => git(['rev-parse', `${ref}^`]);
export const changedFiles = (from, to) =>
  git(['diff', '--name-only', '--no-renames', from, to]).split('\n').filter(Boolean);

/** The files as they are now, without touching what the user staged. */
export function currentTree() {
  const index = git(['rev-parse', '--git-path', 'index']);
  const copy = `${index}.torvik-${process.pid}`;
  try {
    if (existsSync(index)) copyFileSync(index, copy);
    git(['add', '-A'], { GIT_INDEX_FILE: copy });
    return git(['write-tree'], { GIT_INDEX_FILE: copy });
  } finally {
    rmSync(copy, { force: true });
  }
}

/** Saves the files and returns the commit. The reference keeps Git from deleting it. */
export function saveWork(ref) {
  const commit = git([...IDENTITY, 'commit-tree', currentTree(), '-p', 'HEAD', '-m', 'torvik: unfinished work']);
  git(['update-ref', ref, commit]);
  return commit;
}

/** Leaves the last commit in the folder. Refuses to drop what was not saved. */
export function clean(commit) {
  if (currentTree() !== treeOf(commit)) throw new Error('os arquivos mudaram enquanto eram guardados');
  git(['reset', '-q', '--hard', 'HEAD']);
  git(['clean', '-fdq']);
}

/** Brings the work back over a clean folder. False if it conflicts with newer commits. */
export function restoreWork(commit) {
  if (changedFiles(parentOf(commit), commit).length === 0) return true;
  if (tryGit('cherry-pick', '--no-commit', commit) === null) {
    git(['reset', '-q', '--hard', 'HEAD']);
    return false;
  }
  // As the agent left it: nothing staged.
  git(['reset', '-q']);
  return true;
}
