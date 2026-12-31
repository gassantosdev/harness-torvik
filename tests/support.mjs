import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

export const ROOT = path.resolve(import.meta.dirname, '..');
export const ROADMAP = '.harness/specs/roadmap.md';
/** A small configuration, with the roadmap where the tests keep it. */
export const CONFIG = {
  version: 1,
  projectId: 'teste',
  preset: 'nextjs',
  tasks: { roadmap: ROADMAP },
  checks: [
    { name: 'lint', run: 'npm run lint' },
    { name: 'testes', run: 'npm test' },
    { name: 'build', run: 'npm run build' },
  ],
  // Nobody answers in most tests.
  onFailure: { countdown: '1s' },
};
/** Specifications only run after the user approves them. */
const approve = (file, content) =>
  /\.md$/.test(file) && /^## Fase \d/m.test(content) && !/Status:/.test(content)
    ? content.replace(/^(# .*\n)?/, '$1\n**Status:** aprovada\n\n')
    : content;
const FAKE_AGENT = path.join(ROOT, 'tests/fake-agent.sh');

/** The environment without the variables of a loop or a Claude session that may be running. */
function cleanEnv() {
  return Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !/^(RALPH_|TORVIK_|FAKE_|CLAUDE|ANTHROPIC)/.test(name)),
  );
}

export function runHook(file, payload, env = {}) {
  return spawnSync('node', [path.join(ROOT, 'claude/hooks', file)], {
    input: JSON.stringify(payload),
    encoding: 'utf8',
    env: { ...cleanEnv(), CLAUDE_PROJECT_DIR: ROOT, ...env },
  });
}

/** A disposable repository whose checks fail when a flag file exists. */
export function createRepository(files) {
  const base = mkdtempSync(path.join(tmpdir(), 'harness-test-'));
  const dir = path.join(base, 'repository');
  const runs = path.join(base, 'agent-runs');
  const dataEnv = { XDG_DATA_HOME: path.join(base, 'data'), XDG_CONFIG_HOME: path.join(base, 'config') };
  const git = (...args) =>
    execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: 'pipe' });
  const write = (file, content) => {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), approve(file, content));
  };

  const scripts = {
    lint: 'true',
    test: 'test ! -f red.flag',
    build: 'test ! -f build.flag',
  };
  const defaults = {
    '.claude/settings.json': '{}\n',
    'torvik.config.json': JSON.stringify(CONFIG),
    'app.ts': "import 'next';\n",
    'package.json': JSON.stringify({ scripts, dependencies: { next: '^15.0.0' } }),
  };
  for (const [file, content] of Object.entries({ ...defaults, ...files }))
    write(file, content);

  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'harness@example.com');
  git('config', 'user.name', 'harness');
  git('config', 'commit.gpgsign', 'false');
  // The harness and its documents are local, as in the real project.
  write('.git/info/exclude', '/.harness/\n/.claude/\n/.ralph/\n');
  git('add', '-A');
  git('commit', '-qm', 'init');

  const execute = (command, args, env, input, folder = '.') => {
    const result = spawnSync(command, args, {
      cwd: path.join(dir, folder),
      input,
      encoding: 'utf8',
      env: {
        ...cleanEnv(),
        RALPH_AGENT_CMD: FAKE_AGENT,
        RALPH_NOTIFY_CMD: '',
        FAKE_RUNS: runs,
        FAKE_MODE: 'pass',
        RALPH_QUOTA_RETRY: '1',
        ...dataEnv,
        ...env,
      },
    });
    return { code: result.status, output: result.stdout + result.stderr };
  };

  return {
    dir,
    /** The environment of the commands, for a process the test starts itself. */
    env: () => ({ ...cleanEnv(), RALPH_AGENT_CMD: FAKE_AGENT, RALPH_NOTIFY_CMD: '', FAKE_RUNS: runs, FAKE_MODE: 'pass', RALPH_QUOTA_RETRY: '1', ...dataEnv }),
    /** `tvk`, from a folder of the project. */
    vik: (args, env = {}, folder = '.') =>
      execute(process.execPath, [path.join(ROOT, 'bin/torvik.mjs'), ...args], env, undefined, folder),
    /** `tvk` with one answer per line. */
    vikWith: (args, answers, env = {}) =>
      execute(process.execPath, [path.join(ROOT, 'bin/torvik.mjs'), ...args], env, answers.map((answer) => `${answer}\n`).join('')),
    /** A script of the harness, from the project. */
    node: ([script, ...args], env = {}) => execute(process.execPath, [path.join(ROOT, script), ...args], env),
    /** Files of the project folder, ignored ones too, with this text. */
    search: (text) => spawnSync('grep', ['-rl', '--', text, dir], { encoding: 'utf8' }).stdout,
    database: path.join(dataEnv.XDG_DATA_HOME, 'torvik/torvik.db'),
    git,
    write,
    read: (file) => readFileSync(path.join(dir, file), 'utf8'),
    commits: () => Number(git('rev-list', '--count', 'main..HEAD')),
    branch: () => git('branch', '--show-current').trim(),
    agentRuns: () =>
      existsSync(runs) ? readFileSync(runs, 'utf8').trim().split('\n').length : 0,
    reviews: () =>
      existsSync(`${runs}.reviews`) ? readFileSync(`${runs}.reviews`, 'utf8').trim().split('\n').length : 0,
    /** Arguments of each call that only confirms the quota. */
    probes: () => (existsSync(`${runs}.probes`) ? readFileSync(`${runs}.probes`, 'utf8').trim().split('\n') : []),
    /** What each implementation run was asked. */
    prompts: () => readFileSync(`${runs}.prompts`, 'utf8').split('\0').slice(0, -1),
    reviewPrompt: (number) => readFileSync(`${runs}.review-prompts`, 'utf8').split('\0')[number - 1],
    /** Arguments of the last implementation run. */
    agentArgs: () => readFileSync(`${runs}.args`, 'utf8').split('\0'),
    /** Checks sent to the Stop hook: `checks` or `review-checks`. */
    hookChecks: (session) => readFileSync(`${runs}.${session}`, 'utf8'),
    loop: (env = {}, doc = '.harness/phases.md') =>
      execute('bash', [path.join(ROOT, 'core/loop.sh'), doc], env),
    roadmap: (env = {}) =>
      execute('node', [path.join(ROOT, 'core/roadmap.mjs'), 'run'], env),
    menu: (input) => execute('node', [path.join(ROOT, 'core/menu.mjs')], {}, input),
    status: () =>
      execute('node', [path.join(ROOT, 'core/roadmap.mjs'), 'status'], {})
        .output,
    panel: () =>
      execute('node', [path.join(ROOT, 'core/watch.mjs'), '--once'], {})
        .output,
    remove: () => rmSync(base, { recursive: true, force: true }),
  };
}

export function withRepository(files, check) {
  const repository = createRepository(files);
  try {
    check(repository);
  } finally {
    repository.remove();
  }
}
