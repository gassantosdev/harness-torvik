// Lints only the file that was just edited.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

import { PROJECT_DIR } from './context.mjs';

const LINTERS = ['eslint', 'oxlint'];

/** What the linter says, or null. */
export function lintProblem(file) {
  if (!file) return null;
  const fullPath = path.resolve(PROJECT_DIR, file);
  const relativePath = path.relative(PROJECT_DIR, fullPath);
  if (!/^(?!\.).+\.tsx?$/.test(relativePath)) return null;
  const linter = LINTERS.find((name) => existsSync(path.join(PROJECT_DIR, 'node_modules/.bin', name)));
  // A deleted file or a fresh clone has nothing to lint with.
  if (!existsSync(fullPath) || !linter) return null;

  const { status, stdout, stderr } = spawnSync('npx', ['--no-install', linter, relativePath], {
    cwd: PROJECT_DIR,
    encoding: 'utf8',
  });
  return status === 0 ? null : `Lint falhou em ${relativePath}:\n${stdout ?? ''}${stderr ?? ''}`;
}
