import { ROADMAP } from './support.mjs';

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
      '| # | Funcionalidade | Descrição | Depende de | Documento | Status |',
      '|---|---|---|---|---|---|',
      ...rows,
      '',
    ].join('\n'),
  };
}

export const branches = ({ git }) =>
  git('branch', '--format=%(refname:short)').trim().split('\n').sort();

export const CHAIN = [
  ['alfa', '—'],
  ['beta', '1'],
];
