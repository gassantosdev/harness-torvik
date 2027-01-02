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
import { projectNameOf } from './names.mjs';
import { detectArchitecture, detectPersonalData, detectRoadmap, listFiles } from './project-signs.mjs';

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
const SKILL_WORDS = { nestjs: /nest|prisma|backend|api/i, nextjs: /next|react|ui|front|tailwind/i, vite: /vite|react|ui|front|tailwind/i };

function readManifest(folder) {
  const file = path.join(folder, 'package.json');
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    throw Object.assign(new Error(`${file} não é um JSON válido: ${error.message}`), { path: file });
  }
}

/**
 * Runs each reading by itself: one that fails on a file stays without an
 * answer, and the others go on.
 */
function createReader(root) {
  const unreadable = [];
  const attempt = (read, fallback) => {
    try {
      return read();
    } catch (error) {
      // Without a file, it is a mistake of this code.
      if (!error.path) throw error;
      unreadable.push(path.relative(root, error.path));
      return fallback;
    }
  };
  return { attempt, unreadable };
}

function git(root, ...args) {
  try {
    return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
}

/** Null when Git does not tell: an empty folder has no branch yet. */
function detectBase(root) {
  const remote = git(root, 'symbolic-ref', '--short', 'refs/remotes/origin/HEAD').replace(/^origin\//, '');
  if (remote) return remote;
  const branches = git(root, 'branch', '--format=%(refname:short)').split('\n');
  return ['main', 'master'].find((name) => branches.includes(name)) ?? (git(root, 'branch', '--show-current') || null);
}

function detectManager(root, manifest) {
  const declared = manifest?.packageManager?.split('@')[0];
  return declared ?? Object.entries(LOCKS).find(([file]) => existsSync(path.join(root, file)))?.[1] ?? 'npm';
}

/** A script that never ends, or that only says there are no tests, checks nothing. */
const isCheck = (script) => typeof script === 'string' && !/--watch(?!=false|All=false)|no test specified/.test(script);

/** Folders with their own package.json, such as a front end in `web`. */
function detectSubprojects(root, attempt) {
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== 'node_modules')
    .map(({ name }) => name)
    .filter((name) => /^[\w-]+$/.test(name) && isCheck(attempt(() => readManifest(path.join(root, name)), null)?.scripts?.build))
    .map((name) => ({ name, run: `npm --prefix ${name} run build`, paths: [name] }));
}

export function detectChecks(root, { attempt } = createReader(root)) {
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
    ...detectSubprojects(root, attempt),
  ];
  return all.filter(({ name }, index) => all.findIndex((check) => check.name === name) === index);
}

function detectPreset(manifest) {
  const names = Object.keys({ ...manifest?.dependencies, ...manifest?.devDependencies });
  const found = [
    ...(names.includes('@nestjs/core') ? ['nestjs'] : []),
    ...(names.includes('next') ? ['nextjs'] : []),
  ];
  // Vite is also a tool of the other types, such as for their tests.
  if (found.length === 0 && names.includes('vite') && names.includes('react')) return 'vite';
  return found.length === 1 ? found[0] : null;
}

const listFolder = (folder) => (existsSync(folder) ? readdirSync(folder) : []);

/** Names only: a value usually carries a password. */
function detectDatabaseVariables(root) {
  const found = readdirSync(root)
    .filter(isEnvFile)
    .map((file) => ({
      file,
      names: [...readFileSync(path.join(root, file), 'utf8').matchAll(DATABASE_VARIABLE)].map(([, name]) => name),
    }))
    .filter(({ names }) => names.length > 0);
  return { value: [...new Set(found.flatMap(({ names }) => names))], source: found.map(({ file }) => file) };
}

function detectSetup(root, { dependencies = {} } = {}) {
  const compose = COMPOSE_FILES.find((file) => existsSync(path.join(root, file)));
  if (!compose) return { value: [], source: [] };
  const hasMigrations = dependencies['@prisma/client'] && existsSync(path.join(root, 'prisma/migrations'));
  return {
    value: ['docker compose up -d --wait', ...(hasMigrations ? ['npx prisma migrate deploy'] : [])],
    source: [compose, ...(hasMigrations ? ['prisma/migrations'] : [])],
  };
}

/** The ones of a subproject carry its folder in `paths`. */
const checkSources = (checks) => [
  ...new Set(checks.map(({ paths }) => (paths ? `${paths[0]}/package.json` : 'package.json'))),
];

/** Everything that has an origin, as { value, source }: without an answer, `source` is empty. */
function readAnswers(root, manifest, reader) {
  const files = listFiles(root);
  const preset = detectPreset(manifest);
  const base = detectBase(root);
  const checks = detectChecks(root, reader);
  const skills = listFolder(path.join(root, '.claude/skills'));
  const unknown = { value: null, source: [] };
  return {
    name: { value: projectNameOf({}, root), source: ['nome da pasta'] },
    preset: { value: preset, source: preset ? ['package.json'] : [] },
    architecture: detectArchitecture(files, preset),
    personalData: reader.attempt(() => detectPersonalData(root, files), { ...unknown, fields: [] }),
    checks: { value: checks, source: checkSources(checks) },
    setup: detectSetup(root, manifest ?? undefined),
    roadmap: reader.attempt(() => detectRoadmap(root, files), { ...unknown, candidates: [] }),
    base: { value: base ?? 'main', source: base ? ['Git'] : [] },
    databaseVariables: reader.attempt(() => detectDatabaseVariables(root), { value: [], source: [] }),
    skills: { value: skills, source: skills.length > 0 ? ['.claude/skills'] : [] },
  };
}

/** The answers by name, and in `sources` the files each one came from. */
export function detectProject(root) {
  const manifest = readManifest(root);
  const reader = createReader(root);
  const answers = readAnswers(root, manifest, reader);
  const pick = (field) => Object.fromEntries(Object.entries(answers).map(([name, answer]) => [name, answer[field]]));
  return {
    ...pick('value'),
    isEmpty: !manifest && readdirSync(root).every((name) => NOT_CODE.test(name)),
    hasManifest: manifest !== null,
    manager: detectManager(root, manifest),
    personalFields: answers.personalData.fields,
    roadmapCandidates: answers.roadmap.candidates,
    unreadable: reader.unreadable,
    sources: pick('source'),
  };
}

/** Skills of the user that fit the project. The loop only sees the ones inside it. */
export const suggestSkills = (preset, installed) =>
  listFolder(path.join(homedir(), '.claude/skills')).filter(
    (name) => SKILL_WORDS[preset]?.test(name) && !installed.includes(name),
  );

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const checks = detectChecks(process.cwd());
  if (process.argv[2] === 'adopt') {
    const config = JSON.parse(readFileSync(CONFIG_FILE, 'utf8'));
    writeFileSync(CONFIG_FILE, `${JSON.stringify({ ...config, checks }, null, 2)}\n`);
  } else for (const item of LISTINGS.checks({ checks })) console.log(item);
}
