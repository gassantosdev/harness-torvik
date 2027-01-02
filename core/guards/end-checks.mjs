// The checks of every phase, when the agent says it finished.
import { spawnSync } from 'node:child_process';

import { PROJECT_DIR } from './context.mjs';

const MAX_OUTPUT_LINES = 60;

const run = (command, args) =>
  spawnSync(command, args, {
    cwd: PROJECT_DIR,
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 20 * 1024 * 1024,
  });

const hasChangeIn = (paths) =>
  paths.length === 0 ||
  run('git', ['--literal-pathspecs', 'status', '--porcelain', '--', ...paths]).stdout.trim() !== '';

/** What the agent still has to fix, or null. Only the session that implements receives the checks. */
export function findPendingWork() {
  const checks = JSON.parse(process.env.RALPH_CHECKS || '[]');
  if (checks.length === 0) return null;
  const status = run('git', ['status', '--porcelain']);
  if (status.status === 0 && status.stdout.trim() === '') return null;

  const failures = checks.flatMap(({ run: command, paths }) => {
    if (!hasChangeIn(paths)) return [];
    const result = run('bash', ['-o', 'pipefail', '-c', command]);
    if (result.status === 0) return [];
    const output = `${result.stdout ?? ''}${result.stderr ?? ''}`.trimEnd().split('\n');
    return [`${command} falhou:\n${output.slice(-MAX_OUTPUT_LINES).join('\n')}`];
  });
  if (failures.length === 0) return null;

  return `Corrija o código, sem enfraquecer os testes. Depois, rode de novo só o que falhou.\n\n${failures.join('\n\n')}\n`;
}
