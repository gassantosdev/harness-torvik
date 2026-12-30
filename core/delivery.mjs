// Records what each phase delivered: status in the documents and the summary.
//
// Called by loop.sh, from the root of the project:
//   delivery.mjs --doc <file> --roadmap <file> --phase <n> --done <n> --total <n>
//     --branch <name> --report <file> [--cost <text>]
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { slugOf } from './document.mjs';
import { cellsOf, docOfRow, isRow } from './roadmap-index.mjs';

/** Sets the "Status:" line right below a heading, replacing the previous one. */
function setStatus(lines, heading, value) {
  const start = lines.findIndex((line) => heading.test(line));
  if (start === -1) return;
  for (
    let i = start + 1;
    i < lines.length && !lines[i].startsWith('## ');
    i += 1
  ) {
    // Also the approval, which the user may have written in bold.
    if (/^(\*\*)?Status:/.test(lines[i])) {
      const hasBlank = lines[i - 1] === '';
      lines.splice(hasBlank ? i - 1 : i, hasBlank ? 2 : 1);
      break;
    }
  }
  lines.splice(start + 1, 0, '', `Status: ${value}`);
}

function updateDocument(doc, { phase, done, total, date }) {
  const lines = readFileSync(doc, 'utf8').split('\n');
  setStatus(
    lines,
    new RegExp(`^## Fase ${phase}(\\D|$)`),
    `entregue em ${date}`,
  );
  setStatus(
    lines,
    /^# /,
    done === total
      ? `entregue em ${date}`
      : `em andamento (${done}/${total} fases)`,
  );
  writeFileSync(doc, lines.join('\n'));
}

/** Moves the document of a delivered feature, keeping its relative links. */
function archive(doc, target) {
  const text = readFileSync(doc, 'utf8').replace(
    /\]\((?![a-z]+:|#|\/)([^)]+)\)/g,
    (_, link) =>
      `](${path.relative(path.dirname(target), path.join(path.dirname(doc), link))})`,
  );
  mkdirSync(path.dirname(target), { recursive: true });
  renameSync(doc, target);
  writeFileSync(target, text);
}

function updateRoadmap(roadmap, doc, status, movedTo) {
  if (!existsSync(roadmap)) return;
  const lines = readFileSync(roadmap, 'utf8').split('\n');
  const updated = lines.map((line) => {
    if (!isRow(line)) return line;
    const cells = cellsOf(line);
    if (cells.length < 6 || docOfRow(roadmap, cells) !== doc) return line;
    const link = movedTo
      ? `[fases.md](${path.relative(path.dirname(roadmap), movedTo)})`
      : cells[4];
    return `| ${[...cells.slice(0, 4), link, status].join(' | ')} |`;
  });
  writeFileSync(roadmap, updated.join('\n'));
}

/** One file per feature with what each phase delivered. */
function writeDelivery(
  file,
  { doc, phase, done, total, date, branch, report, cost },
) {
  const previous = existsSync(file) ? readFileSync(file, 'utf8') : '';
  const sections = new Map(
    previous
      .split(/^(?=## )/m)
      .filter((section) => /^## Fase \d+/.test(section))
      .map((section) => [
        Number(section.match(/^## Fase (\d+)/)[1]),
        section.trim(),
      ]),
  );
  const title = readFileSync(doc, 'utf8').match(
    new RegExp(`^## Fase ${phase}\\b.*$`, 'm'),
  )?.[0];
  sections.set(phase, `${title ?? `## Fase ${phase}`}\n\n${report.trim()}`);

  const lines = [
    `# Entrega: ${slugOf(doc)}`,
    '',
    `Status: ${done === total ? `entregue em ${date}` : `em andamento (${done}/${total} fases)`}`,
    `Branch: ${branch}`,
    `Documento: ${path.relative(path.dirname(file), doc)}`,
    '',
    ...[...sections.keys()]
      .sort((a, b) => a - b)
      .flatMap((n) => [sections.get(n), '']),
  ];
  if (cost) lines.push('## Custo', '', '```', cost.trim(), '```', '');
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, lines.join('\n'));
}

function record(args) {
  const option = (name) => args[args.indexOf(`--${name}`) + 1];
  const doc = option('doc');
  const roadmap = option('roadmap');
  const entry = {
    doc,
    phase: Number(option('phase')),
    done: Number(option('done')),
    total: Number(option('total')),
    branch: option('branch'),
    report: readFileSync(option('report'), 'utf8').replace(
      /^RALPH-TASK.*$/gm,
      '',
    ),
    cost: args.includes('--cost') ? option('cost') : '',
    date: new Date().toLocaleDateString('sv-SE'),
  };
  const directory = path.dirname(existsSync(roadmap) ? roadmap : doc);
  const folder = path.join(directory, 'entregas', slugOf(doc));
  const delivery = path.join(folder, 'resultado.md');
  // Only fases-<name>.md: the loop rebuilds that path from the archive.
  const archived =
    entry.done === entry.total && path.basename(doc).startsWith('fases-')
      ? path.join(folder, 'fases.md')
      : null;

  updateDocument(doc, entry);
  if (archived) archive(doc, archived);
  writeDelivery(delivery, { ...entry, doc: archived ?? doc });
  updateRoadmap(
    roadmap,
    doc,
    entry.done === entry.total
      ? `entregue em ${entry.date} · [resumo](${path.relative(path.dirname(roadmap), delivery)})`
      : `em andamento (${entry.done}/${entry.total})`,
    archived,
  );
}

record(process.argv.slice(2));
