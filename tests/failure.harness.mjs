// What happens after a feature fails: the menu, the countdown and the summary.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { describe, it } from 'node:test';

import { openDatabase } from '../core/database.mjs';
import { isAsking, isIdle, openPanel, until, withCountdown, withRun } from './menu-support.mjs';
import { roadmapOf } from './roadmap-support.mjs';
import { withRepository } from './support.mjs';

const hasScript = spawnSync('script', ['--version']).status === 0;
const skip = !hasScript && 'sem o comando script';
const TWO = [['alfa', '—'], ['beta', '—']];
const FAIL_ALFA = { FAKE_FAIL: '.harness/specs/fases-alfa.md', RALPH_MAX_ATTEMPTS: '1' };
const RED = { FAKE_MODE: 'red', RALPH_MAX_ATTEMPTS: '1' };
const RED_ODD = { FAKE_MODE: 'red-odd', RALPH_MAX_ATTEMPTS: '1' };
const LOG = '.ralph/execution.log';
const rows = (repository, sql) => {
  const db = openDatabase(repository.database);
  try {
    return db.prepare(sql).all().map((row) => Object.values(row));
  } finally {
    db.close();
  }
};

describe('contagem e falhas seguidas', () => {
  it('sem resposta, segue com as independentes', () =>
    withRepository(roadmapOf([['alfa', '—'], ['beta', '1'], ['gama', '—']]), (repository) => {
      const { code, output } = repository.roadmap(FAIL_ALFA);
      assert.equal(code, 1);
      assert.match(output, /esperando a sua decisão[\s\S]*Sem resposta: seguindo adiante[\s\S]*Beta: bloqueada/);
      assert.match(repository.status(), /Gama +entregue em feat\/gama/);
    }));

  it('sem mais nada para rodar, não espera', () =>
    withRepository(withCountdown('5m', roadmapOf([['alfa', '—'], ['beta', '1']])), (repository) => {
      const { output } = repository.roadmap(FAIL_ALFA);
      assert.doesNotMatch(output, /esperando a sua decisão/);
    }));

  it('duas falhas seguidas encerram', () =>
    withRepository(roadmapOf([...TWO, ['gama', '—']]), (repository) => {
      const { code, output } = repository.roadmap({ FAKE_MODE: 'red', RALPH_MAX_ATTEMPTS: '1' });
      assert.equal(code, 1);
      assert.match(output, /2 falhas seguidas: encerrando/);
      assert.equal(repository.agentRuns(), 2);
    }));

  it('uma entrega entre elas zera a conta', () =>
    withRepository(roadmapOf([...TWO, ['gama', '—'], ['delta', '—']]), (repository) => {
      const { output } = repository.roadmap({ FAKE_MODE: 'red-odd', RALPH_MAX_ATTEMPTS: '1' });
      assert.doesNotMatch(output, /falhas seguidas/);
      assert.match(repository.status(), /Beta +entregue[\s\S]*Delta +entregue/);
      const panel = repository.panel();
      assert.match(panel, /1  Alfa: a fase 1 falhou 1 vezes[\s\S]*checagem: npm test falhou[\s\S]*2  Gama: a fase 1 falhou/);
    }));

  it('encerrado à força durante a contagem, nada se perde', () =>
    withRun(withCountdown('5m', roadmapOf(TWO)), FAIL_ALFA, async (repository) => {
      await until(() => isAsking(repository), 'a pergunta');
      const [[pid]] = rows(repository, 'SELECT pid FROM runs');
      process.kill(pid, 'SIGKILL');
      await until(() => isIdle(repository), 'o processo encerrar');
      assert.match(repository.git('ls-tree', '--name-only', 'refs/torvik/alfa/1'), /^build\.flag$/m);
      repository.git('switch', '-q', 'main');
      const { code, output } = repository.roadmap({ FAKE_MODE: 'fix-build' });
      assert.equal(code, 0, output);
      assert.match(output, /Retomando a fase 1 pela implementação/);
    }));

  it('o stop funciona durante a espera', () =>
    withRun(withCountdown('5m', roadmapOf(TWO)), FAIL_ALFA, async (repository) => {
      await until(() => isAsking(repository), 'a pergunta');
      assert.equal(repository.vik(['stop']).code, 0);
      assert.match(repository.panel(), /Alfa: parado pelo usuário/);
    }));
});

describe('menu da falha no painel', { skip }, () => {
  it('continuar com orientação: cancela a contagem, mantém o código e dá mais tentativas', () =>
    withRun(withCountdown('20s', roadmapOf(TWO)), { FAKE_MODE: 'guided', RALPH_MAX_ATTEMPTS: '1' }, async (repository) => {
      const panel = openPanel(repository);
      await panel.see('Alfa falhou. O que fazer?');
      await panel.see('Sem resposta, segue adiante em');
      panel.press('o');
      await panel.see('Escreva a orientação');
      panel.press('usee a cor azúl');
      panel.press('\x7f');
      panel.press('l é boa\r');
      await until(() => isIdle(repository), 'terminar');
      assert.match(repository.read(LOG), /Fase 1, tentativa 2 de 2/);
      assert.match(repository.status(), /Alfa +entregue[\s\S]*Beta +entregue/);
      assert.deepEqual(rows(repository, 'SELECT answer, guidance, deadline FROM questions'), [['guide', 'usee a cor azúl é boa', null]]);
      const prompts = repository.prompts();
      assert.match(prompts[1], /Orientação do usuário[\s\S]*usee a cor azúl é boa/);
      assert.match(prompts[1], /A tentativa anterior foi reprovada/);
      assert.doesNotMatch(prompts[2], /Orientação do usuário/);
      assert.match(repository.reviewPrompt(1), /Orientação do usuário/);
    }));

  it('recomeçar: o código anterior sai da pasta, continua recuperável, e avisa da migration', () => {
    const files = withCountdown('5m', roadmapOf(TWO));
    return withRun(files, { FAKE_MODE: 'migration-once', RALPH_MAX_ATTEMPTS: '1' }, async (repository) => {
      const panel = openPanel(repository);
      await panel.see('prisma/migrations/2_nova/migration.sql');
      panel.press('r');
      await until(() => isIdle(repository), 'terminar');
      assert.match(repository.read(LOG), /Recomeçando a fase 1\. O código anterior continua em refs\/torvik\/alfa\/1-descartado-\d+/);
      const [ref] = repository.git('for-each-ref', '--format=%(refname)', 'refs/torvik/alfa').trim().split('\n');
      assert.match(repository.git('ls-tree', '-r', '--name-only', ref), /2_nova\/migration\.sql/);
      assert.doesNotMatch(repository.git('ls-tree', '-r', '--name-only', 'feat/alfa'), /2_nova/);
    });
  });

  it('pular segue adiante, e no fim o painel oferece a que falhou', () =>
    withRun(withCountdown('5m', roadmapOf(TWO)), RED_ODD, async (repository) => {
      const panel = openPanel(repository, RED_ODD);
      await panel.see('Alfa falhou. O que fazer?');
      panel.press('p');
      await panel.see('Tentar Alfa de novo:');
      assert.match(repository.status(), /Beta +entregue/);
      // Odd runs fail: the third is this one, and the fourth passes.
      panel.press('c');
      await until(() => rows(repository, 'SELECT id FROM runs').length === 2 && isIdle(repository), 'a nova execução');
      await panel.seeNow('Tentar Alfa de novo:');
      panel.press('c');
      await panel.see('Roadmap concluído');
      await until(() => panel.code !== null, 'o painel fechar');
      assert.equal(panel.code, 0);
    }));

  it('sair encerra sem rodar o resto', () =>
    withRun(withCountdown('5m', roadmapOf(TWO)), FAIL_ALFA, async (repository) => {
      const panel = openPanel(repository);
      await panel.see('Alfa falhou. O que fazer?');
      panel.press('s');
      await panel.see('Tentar Alfa de novo:');
      assert.equal(repository.agentRuns(), 1);
      panel.press('q');
      await until(() => panel.code !== null, 'o painel fechar');
    }));

  it('com várias falhas, só a escolhida no fim roda de novo', () =>
    withRun(roadmapOf([...TWO, ['gama', '1']]), RED, async (repository) => {
      const panel = openPanel(repository, RED);
      await panel.see('Escolha qual tentar de novo:');
      const before = repository.agentRuns();
      panel.press('2');
      await panel.see('Tentar Beta de novo:');
      panel.press('c');
      await until(() => rows(repository, 'SELECT id FROM runs').length === 2 && isIdle(repository), 'a nova execução');
      assert.equal(repository.agentRuns(), before + 1);
      assert.match(repository.read(LOG), /Alfa: pulada a seu pedido[\s\S]*Gama: bloqueada/);
      await panel.seeNow('[q] fechar');
      panel.press('q');
      await until(() => panel.code !== null, 'o painel fechar');
    }));

  it('documento sozinho: o menu aparece no fim', () => {
    const files = { '.harness/phases.md': '## Fase 1: exemplo\n\n| 1.1 Exemplo | teste |\n' };
    const env = { FAKE_MODE: 'red-odd', RALPH_MAX_ATTEMPTS: '1' };
    return withRun(files, env, async (repository) => {
      const panel = openPanel(repository, env);
      await panel.see('Tentar Phases de novo:');
      panel.press('c');
      await panel.see('Concluído: 1 fases');
    }, ['.harness/phases.md']);
  });
});
