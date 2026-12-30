// `vik refine`: opens Claude Code to write the roadmap and the phases with the
// user. The instructions come from the installation, so no project keeps a copy.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { loadConfig } from './config.mjs';

const SOURCE = path.resolve(import.meta.dirname, '../claude/refine');
const read = (name) => readFileSync(path.join(SOURCE, `${name}.md`), 'utf8').trim();

export function refineInstructions({ tasks: { roadmap }, checks, git: { visible } }) {
  const commands = checks.map(({ run, when }) => `\`${run}\`${when ? ' (só na última fase)' : ''}`);
  const values = {
    __MODELS__: [read('roadmap'), read('phases')].join('\n\n---\n\n'),
    __ROADMAP__: roadmap,
    __SPECS__: path.dirname(roadmap),
    __CHECKS__: commands.join(', ') || 'nenhuma ainda',
    __GIT__: visible
      ? '- Os documentos precisam estar commitados antes de rodar: lembre o usuário.'
      : '- Os documentos são locais e ficam fora do Git: não os commite nem cite o Torvik em commit, código ou PR.',
  };
  return Object.entries(values).reduce((text, [name, value]) => text.replaceAll(name, () => value), read('refine'));
}

export function refine(root, request) {
  const agent = process.env.RALPH_AGENT_CMD || 'claude';
  const args = ['--append-system-prompt', refineInstructions(loadConfig(root)), request || 'Refine o projeto comigo.'];
  const { status, error } = spawnSync(agent, args, { cwd: root, stdio: 'inherit' });
  if (error) throw new Error(`Não consegui abrir o Claude Code (${agent}).`);
  return status ?? 1;
}
