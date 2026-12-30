import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { branches, CHAIN, roadmapOf } from './roadmap-support.mjs';
import { ROADMAP, withRepository } from './support.mjs';

describe('roadmap', () => {
  it('entrega em ordem, uma branch por funcionalidade, com status gravado', () =>
    withRepository(roadmapOf(CHAIN), (repository) => {
      const { code, output } = repository.roadmap();
      assert.equal(code, 0, output);
      assert.deepEqual(branches(repository), ['feat/alfa', 'feat/beta', 'main']);
      const delivered = repository.read(ROADMAP).match(/\| entregue em [\d-]+ · \[resumo\]/g);
      assert.equal(delivered?.length, 2);
      const document = repository.read('.harness/specs/entregas/beta/fases.md');
      assert.equal(document.match(/^Status: entregue em /gm)?.length, 2);
      const result = repository.read('.harness/specs/entregas/beta/resultado.md');
      assert.ok(result.includes('pronto'));
    }));

  it('a falha bloqueia a dependente, e a independente segue', () =>
    withRepository(roadmapOf([...CHAIN, ['gama', '—']]), (repository) => {
      const { code, output } = repository.roadmap({ FAKE_FAIL: '.harness/specs/fases-alfa.md' });
      assert.equal(code, 1);
      assert.ok(output.includes('beta: bloqueada'), output);
      assert.deepEqual(branches(repository), ['feat/alfa', 'feat/gama', 'main']);
      assert.equal(repository.git('status', '--porcelain'), '');
      assert.match(output, /alfa: trabalho incompleto guardado\. A próxima execução continua dele/);
      assert.match(repository.git('ls-tree', '--name-only', 'refs/torvik/alfa/1'), /^build\.flag$/m);

      repository.git('switch', '-q', 'main');
      const again = repository.roadmap();
      assert.match(again.output, /Retomando a fase 1 pela implementação/);
      // The flag came back with the work: the build still fails.
      assert.equal(again.code, 1, again.output);
      assert.match(repository.agentArgs()[1], /### Falhou: npm run build/);
    }));

  it('o teto de custo interrompe o roadmap', () =>
    withRepository(roadmapOf(CHAIN), (repository) => {
      const { code, output } = repository.roadmap({ RALPH_MAX_COST: '0.75' });
      assert.equal(code, 1);
      assert.ok(output.includes('teto de custo'), output);
      assert.equal(repository.agentRuns(), 1);
    }));

  it('rodar de novo pula o que já foi entregue', () =>
    withRepository(roadmapOf(CHAIN), (repository) => {
      repository.roadmap();
      repository.git('switch', '-q', 'main');
      const { code, output } = repository.roadmap();
      assert.equal(code, 0, output);
      assert.ok(output.includes('beta: já entregue, pulando'), output);
      assert.equal(repository.agentRuns(), 2);
    }));
});
