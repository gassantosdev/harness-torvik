import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { ROOT } from './support.mjs';

const VIK = path.join(ROOT, 'bin/torvik.mjs');
const FAKE_AGENT = path.join(ROOT, 'tests/fake-agent.sh');

export const manifest = (scripts, dependencies = {}, others = {}) =>
  JSON.stringify({ scripts, dependencies, ...others });

/** A folder with these files and its own home, so the machine's settings do not count. */
export function createProject(files, { isRepository = true } = {}) {
  const base = mkdtempSync(path.join(tmpdir(), 'harness-test-'));
  const dir = path.join(base, 'loja');
  const home = path.join(base, 'home');
  mkdirSync(dir);
  mkdirSync(home);
  writeFileSync(path.join(home, '.gitconfig'), '[user]\nname = harness\nemail = harness@example.com\n');
  const kept = Object.entries(process.env).filter(
    ([name]) => !/^(RALPH_|TORVIK_|FAKE_|CLAUDE|ANTHROPIC|GIT_|DATABASE_|XDG_)/.test(name),
  );
  const env = {
    ...Object.fromEntries(kept),
    HOME: home,
    XDG_DATA_HOME: path.join(base, 'data'),
    RALPH_AGENT_CMD: FAKE_AGENT,
    RALPH_NOTIFY_CMD: '',
    FAKE_RUNS: path.join(base, 'agent-runs'),
  };
  const git = (...args) => execFileSync('git', args, { cwd: dir, env, encoding: 'utf8', stdio: 'pipe' });
  const write = (file, content) => {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), content);
  };
  for (const [file, content] of Object.entries(files)) write(file, content);
  if (isRepository) {
    git('init', '-q', '-b', 'main');
    git('add', '-A');
    git('commit', '-qm', 'init');
  }
  const execute = (command, args, extra, input) => {
    const { status, stdout, stderr } = spawnSync(command, args, { cwd: dir, env: { ...env, ...extra }, input, encoding: 'utf8' });
    return { code: status, output: stdout + stderr };
  };
  return {
    dir,
    home,
    git,
    write,
    has: (file) => existsSync(path.join(dir, file)),
    read: (file) => readFileSync(path.join(dir, file), 'utf8'),
    config: () => JSON.parse(readFileSync(path.join(dir, 'torvik.config.json'), 'utf8')),
    /** Each answer is one line. */
    vik: (args, answers = [], extra = {}) =>
      execute(process.execPath, [VIK, ...args], extra, answers.map((answer) => `${answer}\n`).join('')),
    roadmap: (extra) => execute(process.execPath, [path.join(ROOT, 'core/roadmap.mjs'), 'run'], extra),
    remove: () => rmSync(base, { recursive: true, force: true }),
  };
}

export function withProject(files, check, options) {
  const project = createProject(files, options);
  try {
    check(project);
  } finally {
    project.remove();
  }
}
