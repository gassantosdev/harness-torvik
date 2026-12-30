import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { check, DONE, phases, stopped } from './loop-support.mjs';
import { withRepository } from './support.mjs';

describe('loop', () => {
  it('fase que passa gera um commit na branch da funcionalidade', () =>
    check('pass', {
      ...DONE,
      also: (repository) => assert.equal(repository.branch(), 'feat/phases'),
    }));
  it('fase que falha 3 vezes para sem commit', () =>
    check('broken', stopped('falhou 3 vezes', 3)));
  it('agente que diz pronto com teste vermelho não avança', () =>
    check('red', stopped('falhou 3 vezes', 3)));
  it('documento sem fases é recusado antes de chamar o agente', () =>
    check('pass', stopped('não tem fases', 0), { '.harness/phases.md': '# Sem fases\n' }));
  it('fim de cota para com mensagem clara', () =>
    check('quota', stopped('usage limit reached')));
  it('o painel mostra o custo por fase e o total', () =>
    check('pass', {
      ...DONE,
      also: (repository) => {
        const panel = repository.panel();
        for (const text of ['1/1 tarefas', '✅  1  phases', '💰 US$ 0.75', 'US$ 0.50     US$ 0.25'])
          assert.ok(panel.includes(text), panel);
      },
    }));

  it('em branch de outro trabalho, para sem escolher', () =>
    withRepository(phases(), (repository) => {
      repository.git('switch', '-qc', 'feat/outra');
      const { code, output } = repository.loop();
      assert.equal(code, 1);
      assert.ok(output.includes('não foi criada pelo harness'), output);
      assert.equal(repository.agentRuns(), 0);
    }));
  it('retoma a branch e pula a fase pronta', () =>
    withRepository(phases(), (repository) => {
      repository.loop();
      repository.git('switch', '-q', 'main');
      const { code, output } = repository.loop();
      assert.equal(code, 0, output);
      assert.ok(output.includes('já commitada, pulando'), output);
      assert.equal(repository.agentRuns(), 1);
    }));
});
