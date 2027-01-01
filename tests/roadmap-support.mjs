import { ROADMAP } from './support.mjs';

const HEADER = ['| # | Funcionalidade | Descrição | Depende de | Documento | Status |', '|---|---|---|---|---|---|'];

/** Files of a roadmap: each feature is [name, depends on]. */
export function roadmapOf(features) {
  const rows = features.map(
    ([name, deps], index) =>
      `| ${index + 1} | \`${name}\` | x | ${deps} | [f](fases-${name}.md) | pendente |`,
  );
  return {
    ...Object.fromEntries(
      features.map(([name]) => [
        `.harness/specs/fases-${name}.md`,
        `# Fases: ${name}\n\n## Fase 1: ${name}\n\n| 1.1 Exemplo | teste |\n`,
      ]),
    ),
    [ROADMAP]: [
      '# Roadmap\n\n## Funcionalidades\n',
      ...HEADER,
      ...rows,
      '',
    ].join('\n'),
  };
}

/** Puts a package heading before the row of each feature: { name: number }. */
export const withPackages = (text, packages) =>
  Object.entries(packages).reduce(
    (result, [name, number]) =>
      result.replace(new RegExp(`^\\| \\d+ \\| \`${name}\``, 'm'), (row) => `\n### Pacote ${number}: ${name}\n\n${HEADER.join('\n')}\n${row}`),
    text,
  );

export const branches = ({ git }) =>
  git('branch', '--format=%(refname:short)').trim().split('\n').sort();

export const CHAIN = [
  ['alfa', '—'],
  ['beta', '1'],
];
