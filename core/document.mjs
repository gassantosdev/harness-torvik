// The documents of the harness: names, phases and tasks.
//
// Called by loop.sh:
//   document.mjs <file>   the phases and their tasks, as JSON
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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

if (process.argv[1] === fileURLToPath(import.meta.url))
  console.log(JSON.stringify(parsePhases(readFileSync(process.argv[2], 'utf8'))));
