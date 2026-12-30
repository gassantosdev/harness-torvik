// Stop: runs the unit tests when code changed. Holds the agent only once;
// if the tests still fail, it lets it stop and the loop rejects the phase.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const PROJECT_DIR = process.env.CLAUDE_PROJECT_DIR ?? process.cwd();
const CODE_PATHS = [
  'app',
  'components',
  'lib',
  'sanity',
  'supabase',
  'tests',
  'types',
  '*.ts',
  'package.json',
];
const MAX_OUTPUT_LINES = 60;

const { stop_hook_active: alreadyHeld } = JSON.parse(readFileSync(0, 'utf8'));

function run(command, args) {
  return spawnSync(command, args, {
    cwd: PROJECT_DIR,
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1' },
    maxBuffer: 20 * 1024 * 1024,
  });
}

const status = run('git', ['status', '--porcelain', '--', ...CODE_PATHS]);
if (status.status === 0 && status.stdout.trim() === '') process.exit(0);

// Until the first phase of the roadmap creates it, there is no test script.
const manifest = JSON.parse(readFileSync(path.join(PROJECT_DIR, 'package.json'), 'utf8'));
if (!manifest.scripts?.test) process.exit(0);

const tests = run('npm', ['test']);
if (tests.status === 0) process.exit(0);

if (alreadyHeld) {
  process.stdout.write(JSON.stringify({ systemMessage: 'Os testes unitários continuam falhando.' }));
  process.exit(0);
}

const output = `${tests.stdout ?? ''}${tests.stderr ?? ''}`.trimEnd().split('\n');
process.stderr.write(
  `Os testes unitários falharam. Corrija o código, sem enfraquecer os testes.\n${output.slice(-MAX_OUTPUT_LINES).join('\n')}\n`,
);
process.exit(2);
