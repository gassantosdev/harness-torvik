// Which dependency changes a phase may make. Shared by the hook, which blocks
// the command, and by loop.sh, which checks package.json afterwards.
//
// Usage (called by loop.sh only):
//   node core/deps.mjs snapshot [ref]     every package.json, now or in a Git ref
//   node core/deps.mjs check <snapshot> <approved> <removable>
//   node core/deps.mjs list-unused
//   node core/deps.mjs unused <list-unused of the start of the phase>
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SECTIONS = [
  'dependencies',
  'devDependencies',
  'optionalDependencies',
  'peerDependencies',
];

/** Needed without an import: command line tools and peers of other libs. */
const IMPLICIT = new Map([
  ['react-dom', 'next'],
  ['styled-components', 'sanity'],
  ['@nestjs/platform-express', '@nestjs/core'],
  ['reflect-metadata', '@nestjs/core'],
  ['rxjs', '@nestjs/core'],
  ['@nestjs/schematics', '@nestjs/cli'],
  ['ts-jest', 'jest'],
  ['tsconfig-paths', 'ts-node'],
  ['eslint', ''],
  ['eslint-config-next', ''],
  ['supabase', ''],
  ['typescript', ''],
]);
const CODE = ['*.ts', '*.tsx', '*.js', '*.mjs', '*.cjs', '*.css'];

export const parseList = (text) =>
  (text ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);

/** "next@16" → { name: 'next', version: '16' }; scopes keep their first "@". */
export function parseSpec(spec) {
  const at = spec.lastIndexOf('@');
  return at > 0
    ? { name: spec.slice(0, at), version: spec.slice(at + 1) }
    : { name: spec, version: '' };
}

/**
 * An approval without a version accepts any. With one ("next@16"), the request
 * must state a version inside it: "next", "next@latest" and "next@17" are refused.
 */
export function isApproved({ name, version }, approvals) {
  const approval = approvals.map(parseSpec).find((entry) => entry.name === name);
  if (!approval) return false;
  if (!approval.version) return true;
  const requested = version.replace(/^[\^~=v\s]+/, '');
  return (
    requested === approval.version || requested.startsWith(`${approval.version}.`)
  );
}

function versionsOf(text) {
  const manifest = JSON.parse(text);
  return new Map(
    SECTIONS.flatMap((section) => Object.entries(manifest[section] ?? {})),
  );
}

const git = (...args) =>
  execFileSync('git', args, { encoding: 'utf8', maxBuffer: 50 * 1024 * 1024 });

/** "file name" → version, for every package.json: a repository may have more than one. */
function readManifests(ref) {
  const files = ref
    ? git('ls-tree', '-r', '--name-only', ref)
    : git('ls-files', '--cached', '--others', '--exclude-standard');
  const manifests = files
    .split('\n')
    .filter((file) => path.basename(file) === 'package.json' && (ref || existsSync(file)));
  return new Map(
    manifests.flatMap((file) =>
      [...versionsOf(ref ? git('show', `${ref}:${file}`) : readFileSync(file, 'utf8'))].map(
        ([name, version]) => [`${file} ${name}`, version],
      ),
    ),
  );
}

/** The changes from one manifest to another that the phase did not approve. */
export function findViolations(before, after, approvals, removable) {
  const parse = (key) => {
    const space = key.lastIndexOf(' ');
    const file = key.slice(0, space);
    return { name: key.slice(space + 1), place: file === 'package.json' ? '' : ` (${file})` };
  };
  const changed = [...after]
    .filter(([key, version]) => before.get(key) !== version)
    .map(([key, version]) => ({ ...parse(key), version }))
    .filter((dependency) => !isApproved(dependency, approvals))
    .map(({ name, version, place }) => `${name}@${version} fora da lista aprovada${place}`);
  const removed = [...before.keys()]
    .filter((key) => !after.has(key))
    .map(parse)
    .filter(({ name }) => !removable.includes(name))
    .map(({ name, place }) => `${name} removida sem aprovação${place}`);
  return [...changed, ...removed];
}

/** The types of a lib go away with it: "@types/a__b" belongs to "@a/b". */
const typedLib = (name) => {
  const lib = name.replace('@types/', '');
  return lib.includes('__') ? `@${lib.replace('__', '/')}` : lib;
};

/** Dependencies that no file imports and no script of package.json runs. */
export function findUnused(names, sources, scripts = []) {
  const words = new Set(scripts.flatMap((script) => script.split(/[\s/;&|()]+/)));
  const isImported = (name) => {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const reference = new RegExp(`["']${escaped}(/[^"']*)?["']`);
    return sources.some((source) => reference.test(source));
  };
  return names.filter((name) => {
    if (name === '@types/node') return false;
    if (name.startsWith('@types/'))
      return !names.includes(typedLib(name)) && !isImported(typedLib(name));
    if (IMPLICIT.has(name)) {
      const owner = IMPLICIT.get(name);
      return owner !== '' && !names.includes(owner);
    }
    return !isImported(name) && !words.has(name);
  });
}

function listUnused() {
  // A project that is still empty.
  if (!existsSync('package.json')) return [];
  const files = execFileSync(
    'git',
    ['ls-files', '--cached', '--others', '--exclude-standard', '--', ...CODE],
    { encoding: 'utf8' },
  );
  const sources = files
    .split('\n')
    .filter((file) => file && existsSync(file))
    .map((file) => readFileSync(file, 'utf8'));
  const manifest = readFileSync('package.json', 'utf8');
  const { scripts = {} } = JSON.parse(manifest);
  return findUnused([...versionsOf(manifest).keys()], sources, Object.values(scripts));
}

function main([command, file, approved, removable]) {
  if (command === 'snapshot') {
    for (const [key, version] of readManifests(file)) console.log(`${key}\t${version}`);
    return 0;
  }
  if (command === 'list-unused') {
    for (const name of listUnused()) console.log(name);
    return 0;
  }
  if (command === 'unused') {
    // Many libs work without an import: only what the phase left behind counts.
    const before = readFileSync(file, 'utf8').split('\n');
    const unused = listUnused().filter((name) => !before.includes(name));
    if (unused.length > 0)
      console.log(
        `Libs sem uso no código: ${unused.join(', ')}. Remova as aprovadas em "Dependências removidas"; se faltar aprovação, reporte.`,
      );
    return unused.length > 0 ? 1 : 0;
  }
  const before = new Map(
    readFileSync(file, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => line.split('\t')),
  );
  const violations = findViolations(
    before,
    readManifests(),
    parseList(approved),
    parseList(removable),
  );
  if (violations.length > 0) console.log(violations.join('; '));
  return violations.length > 0 ? 1 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  process.exitCode = main(process.argv.slice(2));
