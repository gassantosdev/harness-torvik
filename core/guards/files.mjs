// Which files the agent may read and change.
import { execFileSync } from 'node:child_process';
import path from 'node:path';

import { AGENT_DIRS, AGENT_DOCS } from '../agent-files.mjs';
import { block, IS_LOOP, isInside, PROJECT_DIR } from './context.mjs';

// The harness tests and the design are protected too: the loop must not change
// its own grade nor the reference it is compared with.
const HARNESS_PATHS = [
  ...AGENT_DIRS.map((folder) => `${folder}/`),
  ...AGENT_DOCS,
  '.harness/',
  '.ralph/',
  'torvik.config.json',
];

function isSecretFile(filePath) {
  const name = path.basename(filePath);
  return /^\.env(\..+)?$/.test(name) && name !== '.env.example';
}

function isProtectedPath(relativePath) {
  const phasesDoc = process.env.RALPH_PHASES_DOC;
  if (phasesDoc && relativePath === path.normalize(phasesDoc)) return true;
  const roadmap = process.env.RALPH_ROADMAP;
  if (roadmap && relativePath === path.normalize(roadmap)) return true;
  return HARNESS_PATHS.some((entry) =>
    entry.endsWith('/') ? relativePath.startsWith(entry) : relativePath === entry,
  );
}

function isTracked(relativePath) {
  const files = execFileSync('git', ['--literal-pathspecs', 'ls-files', '--', relativePath], {
    cwd: PROJECT_DIR,
    encoding: 'utf8',
  });
  return files.trim() !== '';
}

export function checkFile({ file: filePath, isWrite }, protection) {
  if (!filePath) return;
  if (isSecretFile(filePath)) block('o arquivo .env não pode ser lido nem alterado.');
  if (!IS_LOOP) return;

  const relativePath = path.relative(PROJECT_DIR, path.resolve(PROJECT_DIR, filePath));
  if (relativePath.startsWith('..')) block('no loop, só arquivos do repositório.');
  if (isWrite && isProtectedPath(relativePath)) {
    block('no loop, o harness e o documento de fases não podem ser alterados.');
  }
  const entry = isWrite && protection.paths.find((item) => isInside(relativePath, item));
  if (entry) block(`${entry} é protegido pela configuração do projeto.`);
  if (
    isWrite &&
    protection.appendOnly.some((item) => isInside(relativePath, item)) &&
    isTracked(relativePath)
  ) {
    block(`${relativePath} já existe e não pode mudar. Crie um arquivo novo.`);
  }
}
