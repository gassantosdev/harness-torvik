// PostToolUse: lints only the edited file. Exit 2 sends the errors back to the agent.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const PROJECT_DIR = process.env.CLAUDE_PROJECT_DIR ?? process.cwd();

const { tool_input: input = {} } = JSON.parse(readFileSync(0, 'utf8'));
const filePath = input.file_path;
if (!filePath) process.exit(0);

const relativePath = path.relative(PROJECT_DIR, path.resolve(PROJECT_DIR, filePath));
if (!/^(?!\.).+\.tsx?$/.test(relativePath)) process.exit(0);
const linter = ['eslint', 'oxlint'].find((name) =>
  existsSync(path.join(PROJECT_DIR, 'node_modules/.bin', name)),
);
// A deleted file or a fresh clone has nothing to lint with.
if (!existsSync(filePath) || !linter) process.exit(0);

const lint = spawnSync('npx', ['--no-install', linter, relativePath], {
  cwd: PROJECT_DIR,
  encoding: 'utf8',
});
if (lint.status !== 0) {
  process.stderr.write(`Lint falhou em ${relativePath}:\n${lint.stdout ?? ''}${lint.stderr ?? ''}`);
  process.exit(2);
}
