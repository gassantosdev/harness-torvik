import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { openDatabase } from '../core/database.mjs';
import { DOC, FILES, finish, has, promptOf, refs, stop } from './resume-support.mjs';
import { withRepository } from './support.mjs';

describe('código incompleto', () => {
  it('novos, alterados e apagados voltam; o .env não entra', () =>
    withRepository(FILES, (repository) => {
      stop(repository, 'half-quota');
      const saved = repository.git('ls-tree', '--name-only', 'refs/torvik/phases/1');
      assert.match(saved, /^novo\.txt$/m);
      assert.doesNotMatch(saved, /^(apagar\.txt|\.env|\.ralph)$/m);
      // Even if the user throws everything away.
      repository.git('reset', '-q', '--hard');
      repository.git('clean', '-fdq');

      const output = finish(repository);
      assert.match(output, /Retomando a fase 1 pela implementação/);
      const files = repository.git('ls-tree', '--name-only', 'HEAD');
      assert.match(files, /^novo\.txt$/m);
      assert.doesNotMatch(files, /^(apagar\.txt|\.env)$/m);
      assert.match(repository.git('show', 'HEAD:app.ts'), /y/);
    }));

  it('--restart recomeça a fase', () =>
    withRepository(FILES, (repository) => {
      stop(repository, 'half-quota');
      repository.git('reset', '-q', '--hard');
      repository.git('clean', '-fdq');
      const { code, output } = repository.loop({ RALPH_RESTART: '1' });
      assert.equal(code, 0, output);
      assert.doesNotMatch(output, /Retomando/);
      // Out of the project, but not lost.
      assert.match(refs(repository), /^refs\/torvik\/phases\/1-descartado-\d+$/);
      assert.ok(!has(repository, 'novo.txt'));
    }));

  it('o que quebra uma regra não é retomado', () =>
    withRepository({ ...FILES, 'supabase/migrations/1_init.sql': 'x\n' }, (repository) => {
      stop(repository, 'migration');
      assert.match(repository.loop().output, /há mudanças não commitadas/);
      assert.match(refs(repository), /refs\/torvik\/phases\/1/);
      repository.git('reset', '-q', '--hard');
      repository.git('clean', '-fdq');
      assert.doesNotMatch(finish(repository), /Retomando/);
    }));

  it('conflito com um commit novo avisa, guarda o código e recomeça a fase', () =>
    withRepository(FILES, (repository) => {
      stop(repository, 'half-quota');
      repository.git('reset', '-q', '--hard');
      repository.git('clean', '-fdq');
      repository.write('app.ts', 'outra coisa\n');
      repository.git('commit', '-qam', 'manual');
      const { output } = repository.loop();
      assert.match(output, /conflita com commits novos\. A fase recomeça/);
      assert.ok(!has(repository, 'novo.txt'));
      const [ref] = output.match(/refs\/torvik\/phases\/1-conflito-\d+/);
      assert.match(repository.git('ls-tree', '--name-only', ref), /^novo\.txt$/m);
    }));
});

describe('o que o agente recebe na retomada', () => {
  it('o motivo completo da reprovação e as tarefas a confirmar', () =>
    withRepository(FILES, (repository) => {
      stop(repository, 'red', { RALPH_MAX_ATTEMPTS: '1' });
      repository.git('clean', '-fdq', '-e', 'feature.spec.ts');
      const { output } = repository.loop({ RALPH_MAX_ATTEMPTS: '1' });
      assert.match(output, /Retomando a fase 1 pela implementação/);
      const prompt = promptOf(repository);
      assert.match(prompt, /está sendo retomada/);
      assert.match(prompt, /Corrija:\n\n### Falhou: npm test/);
      assert.match(prompt, /Tarefas a confirmar[^\n]*\n\n- 1\.1 Exemplo/);
    }));

  it('a revisão reprovada chega com o texto do revisor', () =>
    withRepository(FILES, (repository) => {
      stop(repository, 'third-time', { RALPH_MAX_ATTEMPTS: '2' });
      finish(repository, { FAKE_MODE: 'third-time' });
      assert.match(promptOf(repository), /Falta validar o valor[\s\S]*const segredo = 1/);
    }));

  it('sem interrupção, o pedido não fala em retomada', () =>
    withRepository(FILES, (repository) => {
      finish(repository);
      assert.doesNotMatch(promptOf(repository), /retomada|a confirmar/);
    }));

  it('documento alterado desde a falha gera aviso e volta para a implementação', () =>
    withRepository(FILES, (repository) => {
      stop(repository, 'review-quota');
      repository.write(DOC, repository.read(DOC).replace('Exemplo | teste', 'Exemplo novo | teste'));
      const output = finish(repository);
      assert.match(output, /aviso: a fase 1 mudou no documento depois que parou/);
      assert.match(output, /pela implementação/);
      assert.match(promptOf(repository), /vale o texto atual/);
    }));
});

describe('banco e Git na retomada', () => {
  const TWO = { ...FILES, [DOC]: [1, 2].map((n) => `## Fase ${n}: f${n}\n\n| ${n}.1 Tarefa | t |\n\nDependências aprovadas: nenhuma.\n`).join('\n') };

  it('fase commitada conta como entregue mesmo se o banco não souber', () =>
    withRepository(TWO, (repository) => {
      assert.equal(repository.loop({ RALPH_MAX_COST: '0.75' }).code, 1);
      assert.equal(repository.commits(), 1);
      const db = openDatabase(repository.database);
      db.exec('DELETE FROM projects');
      db.close();
      const { code, output } = repository.loop();
      assert.equal(code, 0, output);
      assert.match(output, /Fase 1: já commitada, pulando/);
      assert.equal(repository.commits(), 2);
      assert.equal(repository.agentRuns(), 2);
    }));

  it('fase que o banco dá como entregue, mas não está no Git, é refeita', () =>
    withRepository(FILES, (repository) => {
      assert.equal(repository.loop().code, 0);
      repository.git('reset', '-q', '--hard', 'main');
      finish(repository);
      assert.equal(repository.agentRuns(), 2);
    }));
});
