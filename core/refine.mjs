// `tvk refine`: opens the agent to write the roadmap and the phases with the
// user. The instructions come from the installation, so no project keeps a copy.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { loadConfig, toEnvironment } from './config.mjs';
import { providerOf } from './providers/index.mjs';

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
  const config = loadConfig(root);
  const provider = providerOf(toEnvironment(config).RALPH_PROVIDER);
  const { args, env } = provider.refine({
    instructions: refineInstructions(config),
    request: request || 'Refine o projeto comigo.',
  });
  const { status, error } = spawnSync(provider.binary(), args, { cwd: root, stdio: 'inherit', env: { ...process.env, ...env } });
  if (error) throw new Error(`Não consegui abrir o ${provider.label} (${provider.binary()}).`);
  return status ?? 1;
}
