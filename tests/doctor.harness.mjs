import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { manifest, withProject } from './project-support.mjs';
import { CONFIG } from './support.mjs';

const FILES = {
  'package.json': manifest({ lint: 'true', test: 'true', build: 'true' }, { next: '^16' }),
  'node_modules/x': '',
  '.gitignore': '.env\nnode_modules/\n',
};
const configOf = (changes) => ({ 'torvik.config.json': JSON.stringify({ ...CONFIG, ...changes }) });

/** The fake agent records a run when called: the doctor must never do it. */
function diagnose(files, changes, expected, { env, prepare } = {}) {
  withProject({ ...FILES, ...configOf(changes), ...files }, (project) => {
    prepare?.(project);
    const { code, output } = project.vik(['doctor'], [], env);
    assert.equal(code, expected.code, output);
    for (const pattern of expected.shows ?? []) assert.match(output, pattern);
    for (const pattern of expected.hides ?? []) assert.doesNotMatch(output, pattern);
    assert.ok(!project.has('../agent-runs'), 'chamou o agente');
  });
}
const trust = ({ dir, home }) =>
  writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ projects: { [dir]: { hasTrustDialogAccepted: true } } }));

describe('tvk doctor', () => {
  it('projeto pronto', () =>
    diagnose({}, {}, { code: 0, shows: [/Nada impede/, /Ainda não há roadmap/], hides: [/⛔|confiável/] }, { prepare: trust }));
  it('comando que o harness nega ao agente', () =>
    diagnose({}, { checks: [{ name: 'banco', run: 'npx prisma migrate reset' }] }, { code: 1, shows: [/checagem banco é um comando negado.*reset/] }));
  it('comando proibido em protect.commands', () =>
    diagnose({}, { protect: { commands: ['npm test'] } }, { code: 1, shows: [/checagem testes é um comando negado/] }));
  it('comando negado no .claude do projeto', () =>
    diagnose(
      { '.claude/settings.json': JSON.stringify({ permissions: { deny: ['Bash(npm run build:*)'], allow: ['Bash(ls)'] } }) },
      {},
      { code: 1, shows: [/checagem build é um comando negado em \.claude\/settings\.json/, /permissões do \.claude do projeto não vão valer/], hides: [/checagem lint/] },
    ));
  it('script que não existe', () =>
    diagnose({}, { checks: [{ name: 'tipos', run: 'npm run tipos' }] }, { code: 1, shows: [/script tipos, que não existe/] }));
  it('ferramenta ausente', () =>
    diagnose({}, {}, { code: 1, shows: [/Ferramenta ausente: claude-ausente/] }, { env: { RALPH_AGENT_CMD: 'claude-ausente' } }));
  it('variável de produção, sem mostrar o valor', () => {
    const files = { '.env': 'DATABASE_URL=postgres://u:segredo@banco.example.com/x\n' };
    const expected = { code: 1, shows: [/DATABASE_URL não aponta para esta máquina/], hides: [/segredo|example\.com/] };
    diagnose(files, {}, expected);
    diagnose(files, { protect: { localEnv: ['DATABASE_URL'] } }, expected);
    diagnose(files, { protect: { blankEnv: ['DATABASE_URL'] } }, { code: 0, hides: [/DATABASE_URL/] });
  });
  it('sobra do webhook no projeto: mostra o arquivo e o nome, sem o valor', () => {
    const files = {
      '.env.local': 'RALPH_WEBHOOK_URL=https://antigo.example.com/x\nexport RALPH_WEBHOOK_KEY="segredo"\n',
      '.env': '# RALPH_WEBHOOK_URL=x\nRALPH_WEBHOOK_KEY=segredo\n',
    };
    const shows = [/\.env\.local define RALPH_WEBHOOK_URL e RALPH_WEBHOOK_KEY/, /\.env define RALPH_WEBHOOK_KEY/];
    diagnose(files, {}, { code: 0, shows, hides: [/segredo|antigo\.example/, /\.env define RALPH_WEBHOOK_URL/] });
    diagnose({ '.env': 'PORT=3000\n' }, {}, { code: 0, hides: [/RALPH_WEBHOOK/] });
  });
  it('pasta não confiável', () => diagnose({}, {}, { code: 0, shows: [/não é confiável no Claude Code/] }));
  it('branch base, configuração e roadmap com erro', () => {
    diagnose({}, { git: { base: 'develop' } }, { code: 1, shows: [/branch base não existe: develop/] });
    diagnose({}, { preset: 'django' }, { code: 1, shows: [/preset: use nestjs, nextjs, vite ou other/] });
    diagnose({ '.harness/specs/roadmap.md': '# R\n\n## Funcionalidades\n' }, {}, { code: 1, shows: [/Roadmap: o roadmap não tem linhas/] });
  });
  it('arquivo de roadmap sem funcionalidades', () =>
    diagnose({ '.harness/specs/roadmap.md': '# R\n' }, {}, { code: 0, shows: [/Ainda não há roadmap/] }));
  it('checagem esquecida e documento sem aprovação', () =>
    diagnose(
      {
        '.harness/specs/roadmap.md': '## Funcionalidades\n\n| 1 | `a` | x | — | [f](fases-a.md) | pendente |\n',
        '.harness/specs/fases-a.md': '# A\n\n## Fase 1: a\n',
      },
      { checks: [{ name: 'testes', run: 'npm test' }] },
      { code: 0, shows: [/tem "npm run lint", que não está em checks/, /falta a sua aprovação.*fases-a\.md/] },
    ));
});
