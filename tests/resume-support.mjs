import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';

import { phases } from './loop-support.mjs';

export const DOC = '.harness/phases.md';
export const FILES = { ...phases(), '.gitignore': '.env\n', 'apagar.txt': 'x\n' };
/** The prompt of the last implementation. */
export const promptOf = (repository) => repository.agentArgs()[1];
export const refs = (repository) => repository.git('for-each-ref', '--format=%(refname)', 'refs/torvik').trim();
export const has = (repository, file) => existsSync(path.join(repository.dir, file));
export const stop = (repository, mode, env = {}) => {
  const { code, output } = repository.loop({ FAKE_MODE: mode, ...env });
  assert.equal(code, 1, output);
};
/** Runs again and expects the phase to be delivered. */
export const finish = (repository, env = {}) => {
  const { code, output } = repository.loop(env);
  assert.equal(code, 0, output);
  assert.equal(repository.commits(), 1);
  assert.equal(repository.git('status', '--porcelain'), '');
  assert.equal(refs(repository), '');
  return output;
};
