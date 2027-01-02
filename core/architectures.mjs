// The architectures the harness knows: one file each, in presets/architectures,
// with the rules the agent follows and the reviewer checks.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const PRESETS = path.resolve(import.meta.dirname, '../presets');

/** [name, what the user reads, presets it fits] */
const ARCHITECTURES = [
  ['use-cases', 'Use cases com repositório abstrato', ['nestjs']],
  ['ports-and-adapters', 'Portas e adaptadores (hexagonal)', ['nestjs']],
  ['nest-modules', 'Módulos do Nest, com regra nos services', ['nestjs']],
  ['feature-folders', 'Pastas por funcionalidade', ['nextjs', 'vite']],
  ['layers', 'Camadas: componentes, hooks e services', ['nextjs', 'vite']],
];

export const architecturesOf = (preset) => ARCHITECTURES.filter(([, , presets]) => presets.includes(preset));

/** A name of the list, or a document of the project that describes its own. */
export const isArchitecture = (value) =>
  ARCHITECTURES.some(([name]) => name === value) ||
  (/^[^\n]+\.md$/.test(value) && !path.isAbsolute(value) && !path.normalize(value).startsWith('..'));

export function readArchitecture(value, root = process.cwd()) {
  if (!value) return '';
  if (!value.endsWith('.md')) return readFileSync(path.join(PRESETS, 'architectures', `${value}.md`), 'utf8').trim();
  if (!existsSync(path.join(root, value))) throw new Error(`architecture: arquivo não encontrado: ${value}`);
  return `Arquitetura: leia \`${value}\` antes de começar. O que esse documento define é obrigatório.`;
}
