// What a project already answers by itself: type, commands, branch and database.
//
// Called by loop.sh, for a project that started empty:
//   detect.mjs checks   the checks found now, four items each, as config.mjs lists them
//   detect.mjs adopt    writes those checks in torvik.config.json
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { CONFIG_FILE, LISTINGS } from './config.mjs';
import { isEnvFile } from './local-env.mjs';

const LOCKS = {
  'pnpm-lock.yaml': 'pnpm',
  'yarn.lock': 'yarn',
  'bun.lock': 'bun',
  'bun.lockb': 'bun',
  'package-lock.json': 'npm',
};
/** Script of package.json → check. The order is the one they run in. */
const CHECK_SCRIPTS = [
  ['lint', 'lint'],
  ['typecheck', 'typecheck'],
  ['type-check', 'typecheck'],
  ['test', 'testes'],
  ['build', 'build'],
  ['test:e2e', 'e2e'],
];
const COMPOSE_FILES = ['compose.yaml', 'compose.yml', 'docker-compose.yml', 'docker-compose.yaml'];
const DATABASE_VARIABLE = /^\s*(?:export\s+)?((?:\w*_)?(?:DATABASE|DIRECT|POSTGRES|MONGO|MONGODB|REDIS)_(?:URL|URI))\s*=/gm;
/** What may exist in a folder that is still empty as a project. */
const NOT_CODE = /^(\..*|README.*|LICENSE.*|docs|.*\.md|torvik\.config\.json)$/i;
const SKILL_WORDS = { nestjs: /nest|prisma|backend|api/i, nextjs: /next|react|ui|front|tailwind/i };

function readManifest(folder) {
  const file = path.join(folder, 'package.json');
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Error(`${file} não é um JSON válido: ${error.message}`);
  }
}

function git(root, ...args) {
  try {
    return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
}

export function detectBase(root) {
  const remote = git(root, 'symbolic-ref', '--short', 'refs/remotes/origin/HEAD').replace(/^origin\//, '');
  if (remote) return remote;
  const branches = git(root, 'branch', '--format=%(refname:short)').split('\n');
  return ['main', 'master'].find((name) => branches.includes(name)) ?? (git(root, 'branch', '--show-current') || 'main');
}

function detectManager(root, manifest) {
  const declared = manifest?.packageManager?.split('@')[0];
  return declared ?? Object.entries(LOCKS).find(([file]) => existsSync(path.join(root, file)))?.[1] ?? 'npm';
}

/** A script that never ends, or that only says there are no tests, checks nothing. */
const isCheck = (script) => typeof script === 'string' && !/--watch(?!=false|All=false)|no test specified/.test(script);

/** Folders with their own package.json, such as a front end in `web`. */
function detectSubprojects(root) {
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== 'node_modules')
    .map(({ name }) => name)
    .filter((name) => /^[\w-]+$/.test(name) && isCheck(readManifest(path.join(root, name))?.scripts?.build))
    .map((name) => ({ name, run: `npm --prefix ${name} run build`, paths: [name] }));
}

export function detectChecks(root) {
  const manifest = readManifest(root);
  if (!manifest) return [];
  const { scripts = {}, dependencies = {} } = manifest;
  const found = CHECK_SCRIPTS.filter(([script]) => isCheck(scripts[script])).map(([script, name]) => ({
    name,
    run: script === 'test' ? 'npm test' : `npm run ${script}`,
    ...(name === 'e2e' ? { when: 'last-phase' } : {}),
  }));
  const all = [
    // The client is not in Git: a schema changed by the phase needs a new one.
    ...(dependencies['@prisma/client'] ? [{ name: 'prisma', run: 'npx prisma generate' }] : []),
    ...found,
    ...detectSubprojects(root),
  ];
  return all.filter(({ name }, index) => all.findIndex((check) => check.name === name) === index);
}

function detectPreset(manifest) {
  const names = Object.keys({ ...manifest?.dependencies, ...manifest?.devDependencies });
  const found = [
    ...(names.includes('@nestjs/core') ? ['nestjs'] : []),
    ...(names.includes('next') ? ['nextjs'] : []),
  ];
  return found.length === 1 ? found[0] : null;
}

const listFolder = (folder) => (existsSync(folder) ? readdirSync(folder) : []);

/** Names only: a value usually carries a password. */
const detectDatabaseVariables = (root) => [
  ...new Set(
    readdirSync(root)
      .filter(isEnvFile)
      .flatMap((file) => [...readFileSync(path.join(root, file), 'utf8').matchAll(DATABASE_VARIABLE)])
      .map(([, name]) => name),
  ),
];

function detectSetup(root) {
  const { dependencies = {} } = readManifest(root) ?? {};
  if (!COMPOSE_FILES.some((file) => existsSync(path.join(root, file)))) return [];
  const hasMigrations = dependencies['@prisma/client'] && existsSync(path.join(root, 'prisma/migrations'));
  return ['docker compose up -d --wait', ...(hasMigrations ? ['npx prisma migrate deploy'] : [])];
}

export function detectProject(root) {
  const manifest = readManifest(root);
  const preset = detectPreset(manifest);
  const skills = listFolder(path.join(root, '.claude/skills'));
  return {
    isEmpty: !manifest && readdirSync(root).every((name) => NOT_CODE.test(name)),
    hasManifest: manifest !== null,
    manager: detectManager(root, manifest),
    preset,
    base: detectBase(root),
    checks: detectChecks(root),
    setup: detectSetup(root),
    databaseVariables: detectDatabaseVariables(root),
    skills,
  };
}

/** Skills of the user that fit the project. The loop only sees the ones inside it. */
export const suggestSkills = (preset, installed) =>
  listFolder(path.join(homedir(), '.claude/skills')).filter(
    (name) => SKILL_WORDS[preset].test(name) && !installed.includes(name),
  );

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const checks = detectChecks(process.cwd());
  if (process.argv[2] === 'adopt') {
    const config = JSON.parse(readFileSync(CONFIG_FILE, 'utf8'));
    writeFileSync(CONFIG_FILE, `${JSON.stringify({ ...config, checks }, null, 2)}\n`);
  } else for (const item of LISTINGS.checks({ checks })) console.log(item);
}
