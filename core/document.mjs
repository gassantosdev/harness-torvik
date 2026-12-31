// The documents of the harness: names, phases and tasks.
//
// Called by loop.sh:
//   document.mjs <file>            the phases and their tasks, as JSON
//   document.mjs approved <file>   fails if the user did not approve it
//   document.mjs title <file>      the name of the feature, for the notifications
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { capitalize, nameFromFile } from './names.mjs';

export const isRoadmap = (file) =>
  existsSync(file) && statSync(file).isFile() && /^## Funcionalidades/m.test(readFileSync(file, 'utf8'));

// A delivered feature lives in <specs>/entregas/<name>/fases.md.
const isArchived = (doc) =>
  path.basename(doc) === 'fases.md' && path.basename(path.dirname(path.dirname(doc))) === 'entregas';

export const slugOf = (doc) =>
  isArchived(doc) ? path.basename(path.dirname(doc)) : path.basename(doc, '.md').replace(/^fases-/, '');

/** The path before the delivery: the ledger of phases and the database carry it. */
export const originalOf = (doc) =>
  isArchived(doc) ? path.join(path.dirname(doc), '..', '..', `fases-${slugOf(doc)}.md`) : doc;

/** The name to read: the title of the document, delivered or not, or the name of its file. */
export function titleOf(doc, root = '.') {
  const archived = path.join(path.dirname(doc), 'entregas', slugOf(doc), 'fases.md');
  const file = [doc, archived].map((name) => path.join(root, name)).find((name) => existsSync(name));
  const heading = file ? readFileSync(file, 'utf8').split(/^## /m)[0] : '';
  const title = heading.match(/^# +(?:Fases:)?(.*)$/m)?.[1].trim();
  return title ? capitalize(title) : nameFromFile(slugOf(doc));
}

/** "**Status:** aprovada" before the first phase. The loop itself writes the other two. */
export const isApproved = (text) =>
  /^(\*\*)?Status:(\*\*)?\s*(aprovad[ao]|em andamento|entregue)\b/im.test(text.split(/^## /m)[0]);

/** The files where the user writes what to do, as Git paths. */
export function specPaths(roadmap) {
  const folder = path.dirname(roadmap);
  return [roadmap, path.join(folder, 'fases-*.md')];
}

/** [{ n, title, tasks: [{ id, title }] }]. Tasks are table rows "| 1.1 Title | ...". */
export function parsePhases(text) {
  const phases = [];
  let phase = null;
  for (const line of text.split('\n')) {
    if (line.startsWith('## ')) {
      const [, n, title] = line.match(/^## Fase (\d+)[: ]*(.*)$/) ?? [];
      phase = n ? { n: Number(n), title: title.trim(), tasks: [] } : null;
      if (phase) phases.push(phase);
    }
    const [, id, title] = line.match(/^\| *(\d+\.\d+) +([^|]*[^| ]) *\|/) ?? [];
    if (phase && id) phase.tasks.push({ id, title });
  }
  return phases;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [command, file] = process.argv.slice(2);
  if (command === 'approved') process.exitCode = isApproved(readFileSync(file, 'utf8')) ? 0 : 1;
  else if (command === 'title') console.log(titleOf(file));
  else console.log(JSON.stringify(parsePhases(readFileSync(command, 'utf8'))));
}
