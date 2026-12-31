// The specifications: approved before running, frozen while they run.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { isApproved } from '../core/document.mjs';
import { isAsking, isIdle, until, withCountdown, withRun } from './menu-support.mjs';
import { CHAIN, roadmapOf } from './roadmap-support.mjs';
import { CONFIG, withRepository } from './support.mjs';

const DRAFT = '# Fases: beta\n\nStatus: rascunho\n\n## Fase 1: beta\n\n| 1.1 Exemplo | teste |\n';
const BETA = '.harness/specs/fases-beta.md';
const TWO = [['alfa', '—'], ['beta', '—']];

/** The same roadmap, in a folder that Git sees. */
function versioned(features, config = {}) {
  const moved = Object.entries(roadmapOf(features)).map(([file, text]) => [file.replace('.harness/', 'docs/'), text]);
  return {
    ...Object.fromEntries(moved),
    'torvik.config.json': JSON.stringify({ ...CONFIG, tasks: { roadmap: 'docs/specs/roadmap.md' }, ...config }),
  };
}

describe('aprovação', () => {
  it('reconhece a linha no topo, com ou sem negrito, e só no topo', () => {
    for (const line of ['**Status:** aprovada', 'Status: aprovado', 'Status: entregue em 2026-12-30', 'Status: em andamento (1/2 fases)'])
      assert.ok(isApproved(`# T\n\n${line}\n\n## Fase 1\n`), line);
    for (const text of ['# T\n\n## Fase 1\n', '# T\n\n**Status:** não aprovada\n', '# T\n\n## Fase 1\n\nStatus: aprovada\n', '# T\n\nStatus: rascunho\n'])
      assert.ok(!isApproved(text), text);
  });

  it('a não aprovada não roda: avisa, espera a contagem e segue', () =>
    withRepository({ ...roadmapOf([...TWO, ['gama', '2'], ['delta', '—']]), [BETA]: DRAFT }, (repository) => {
      const { code, output } = repository.roadmap();
      assert.equal(code, 1);
      assert.match(output, /Beta: não está aprovada\. Escreva "\*\*Status:\*\* aprovada" no topo de \.harness\/specs\/fases-beta\.md/);
      assert.match(output, /Gama: bloqueada/);
      assert.match(repository.status(), /Beta +aguardando aprovação[\s\S]*Delta +entregue/);
      assert.match(repository.panel(), /❌ Beta: não está aprovada/);
    }));

  it('aprovada durante a espera, roda sozinha', () =>
    withRun(withCountdown('5m', roadmapOf(CHAIN)), { FAKE_MODE: 'slow' }, async (repository) => {
      // A draft from the start is settled before the run.
      repository.write(BETA, DRAFT);
      repository.write('.ralph/go', '');
      await until(() => isAsking(repository), 'a pergunta');
      assert.match(repository.panel(), /❓ Beta não está aprovada/);
      repository.write(BETA, DRAFT.replace('rascunho', 'aprovada'));
      await until(() => isIdle(repository), 'terminar');
      assert.match(repository.status(), /Beta +entregue/);
    }));

  it('documento sozinho sem aprovação é recusado antes de criar a branch', () =>
    withRepository({ '.harness/phases.md': DRAFT }, (repository) => {
      const { code, output } = repository.loop();
      assert.equal(code, 1);
      assert.match(output, /a especificação não está aprovada/);
      assert.deepEqual([repository.branch(), repository.agentRuns()], ['main', 0]);
    }));

  it('a entrega troca a linha da aprovação', () =>
    withRepository(roadmapOf([['alfa', '—']]), (repository) => {
      repository.roadmap();
      const text = repository.read('.harness/specs/entregas/alfa/fases.md');
      assert.doesNotMatch(text, /aprovada/);
      assert.match(text, /^# Fases: alfa\n\nStatus: entregue em /);
    }));
});

describe('mudanças durante a execução', () => {
  for (const [name, features, alfa, beta] of [
    ['fora do Git', roadmapOf, '.harness/specs/fases-alfa.md', BETA],
    ['no Git', versioned, 'docs/specs/fases-alfa.md', 'docs/specs/fases-beta.md'],
  ]) {
    it(`${name}: a da próxima é lida`, () =>
      withRepository(features(CHAIN), (repository) => {
        const { code, output } = repository.roadmap({ FAKE_MODE: 'edit-once', FAKE_EDIT: beta, FAKE_TEXT: '\n## Fase 2: nova' });
        assert.match(output, /Beta[\s\S]*Fase 2, tentativa 1/);
        assert.equal(code, 0, output);
      }));

    it(`${name}: a da atual gera aviso e não altera a execução`, () =>
      withRepository(features([['alfa', '—']]), (repository) => {
        const { code, output } = repository.roadmap({ FAKE_MODE: 'edit-spec', FAKE_EDIT: alfa, FAKE_TEXT: '\n## Fase 2: nova' });
        assert.equal(code, 0, output);
        assert.match(output, /mudou durante a execução e voltou à versão do início\. A mudança está em (\S+)\./);
        assert.match(repository.read(output.match(/A mudança está em (\S+)\./)[1]), /Fase 2: nova/);
        assert.doesNotMatch(output, /Fase 2, tentativa/);
        assert.equal(repository.git('status', '--porcelain'), '');
      }));
  }

  it('no Git: a mudança da próxima vai em commit próprio', () =>
    withRepository(versioned(CHAIN), (repository) => {
      repository.roadmap({ FAKE_MODE: 'edit-spec', FAKE_EDIT: 'docs/specs/fases-beta.md' });
      const subjects = repository.git('log', '--format=%s', 'main..feat/alfa').trim().split('\n');
      assert.deepEqual(subjects.at(-1), 'docs(specs): update the specifications');
      assert.equal(subjects.length, 2);
    }));

  it('no Git: a mudança da próxima não se perde se a atual falhar', () =>
    withRepository(versioned(TWO), (repository) => {
      const { output } = repository.roadmap({ FAKE_MODE: 'edit-red', FAKE_EDIT: 'docs/specs/fases-beta.md', RALPH_MAX_ATTEMPTS: '1' });
      assert.match(output, /Beta[\s\S]*implementando/);
      assert.match(repository.git('show', 'feat/beta:docs/specs/entregas/beta/fases.md'), /^mudou$/m);
      assert.equal(repository.git('status', '--porcelain'), '');
    }));

  it('funcionalidade incluída no roadmap durante a execução também roda', () =>
    withRepository({ ...roadmapOf([['alfa', '—']]), [BETA]: DRAFT.replace('rascunho', 'aprovada') }, (repository) => {
      const row = '| 2 | `beta` | x | — | [f](fases-beta.md) | pendente |';
      const { code, output } = repository.roadmap({ FAKE_MODE: 'edit-once', FAKE_EDIT: '.harness/specs/roadmap.md', FAKE_TEXT: row });
      assert.equal(code, 0, output);
      assert.match(output, /O roadmap mudou/);
      assert.match(repository.status(), /Beta +entregue/);
      assert.match(repository.panel(), /📦 2\/2 funcionalidades/);
    }));
});
