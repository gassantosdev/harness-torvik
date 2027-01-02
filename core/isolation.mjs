// Decides which files of the harness Git may see, from `git.visible`.
//
// Usage (called by loop.sh and roadmap.mjs only):
//   node core/isolation.mjs
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { AGENT_DIRS, AGENT_DOCS } from './agent-files.mjs';
import { CONFIG_FILE, loadConfig } from './config.mjs';

/** Logs and costs of this machine: never in a commit. */
const ALWAYS_LOCAL = ['/.ralph/'];
const HARNESS_FILES = ['/.harness/', '/.claude/', '/CLAUDE.md', '/AGENTS.md', `/${CONFIG_FILE}`];
/** Of the other agents. The project may already have them in Git, for its own use. */
const OTHER_AGENT_FILES = [...AGENT_DIRS.map((folder) => `/${folder}/`), ...AGENT_DOCS.map((file) => `/${file}`)].filter(
  (entry) => !HARNESS_FILES.includes(entry),
);
const MAX_LISTED = 3;

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const trackedIn = (entries) =>
  entries.length > 0 ? git('ls-files', '--', ...entries.map((entry) => entry.slice(1))) : '';

/**
 * Hides the local files through the exclude file of this clone, so not even
 * .gitignore mentions them. Returns a notice for the user, or null.
 */
export function isolate({ git: { visible } }) {
  const local = visible ? ALWAYS_LOCAL : [...ALWAYS_LOCAL, ...HARNESS_FILES];
  const tracked = trackedIn(local);
  if (tracked) {
    const files = tracked.split('\n').slice(0, MAX_LISTED).join(' ');
    const hint = visible ? '' : ' Tire-os do Git ou use git.visible: true.';
    throw new Error(`há arquivos do harness versionados: ${files}.${hint}`);
  }

  if (!visible) local.push(...OTHER_AGENT_FILES.filter((entry) => !trackedIn([entry])));

  const file = git('rev-parse', '--git-path', 'info/exclude');
  const text = existsSync(file) ? readFileSync(file, 'utf8') : '';
  const excluded = new Set(text.split('\n'));
  const missing = local.filter((entry) => !excluded.has(entry));
  if (missing.length > 0) {
    mkdirSync(path.dirname(file), { recursive: true });
    const separator = text === '' || text.endsWith('\n') ? '' : '\n';
    appendFileSync(file, `${separator}${missing.join('\n')}\n`);
  }

  // The user may have written these lines: they are reported, not removed.
  const hidden = visible ? HARNESS_FILES.filter((entry) => excluded.has(entry)) : [];
  // Archiving a document would delete it from Git and leave the new file out.
  if (trackedIn(hidden))
    throw new Error(`${file} esconde arquivos que estão versionados. Remova dele: ${hidden.join(' ')}`);
  return hidden.length > 0
    ? `git.visible é true, mas ${file} ainda esconde: ${hidden.join(' ')}`
    : null;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const notice = isolate(loadConfig());
    if (notice) console.log(notice);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
