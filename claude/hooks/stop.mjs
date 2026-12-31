// Stop: runs the checks of every phase when something changed. Holds the agent
// only once: after that the loop runs them again and rejects the phase.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const PROJECT_DIR = process.env.CLAUDE_PROJECT_DIR ?? process.cwd();
const MAX_OUTPUT_LINES = 60;

const { stop_hook_active: alreadyHeld } = JSON.parse(readFileSync(0, 'utf8'));
// The loop only sends the checks to the session that implements.
const checks = JSON.parse(process.env.RALPH_CHECKS || '[]');
if (alreadyHeld || checks.length === 0) process.exit(0);

const run = (command, args) =>
  spawnSync(command, args, {
    cwd: PROJECT_DIR,
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 20 * 1024 * 1024,
  });

const status = run('git', ['status', '--porcelain']);
if (status.status === 0 && status.stdout.trim() === '') process.exit(0);

const hasChangeIn = (paths) =>
  paths.length === 0 ||
  run('git', ['--literal-pathspecs', 'status', '--porcelain', '--', ...paths]).stdout.trim() !== '';

const failures = checks.flatMap(({ run: command, paths }) => {
  if (!hasChangeIn(paths)) return [];
  const result = run('bash', ['-o', 'pipefail', '-c', command]);
  if (result.status === 0) return [];
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`.trimEnd().split('\n');
  return [`${command} falhou:\n${output.slice(-MAX_OUTPUT_LINES).join('\n')}`];
});
if (failures.length === 0) process.exit(0);

process.stderr.write(
  `Corrija o código, sem enfraquecer os testes. Depois, rode de novo só o que falhou.\n\n${failures.join('\n\n')}\n`,
);
process.exit(2);
