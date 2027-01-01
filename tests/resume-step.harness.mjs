import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import { openDatabase } from '../core/database.mjs';
import { DOC, FILES, finish, has, stop } from './resume-support.mjs';
import { CONFIG, createRepository, withRepository } from './support.mjs';

async function until(condition, what) {
  for (let i = 0; i < 200; i += 1) {
    if (await condition()) return;
    await sleep(100);
  }
  assert.fail(`não aconteceu: ${what}`);
}

describe('etapa retomada', () => {
  it('na revisão: só ela roda', () =>
    withRepository({ ...FILES, 'torvik.config.json': JSON.stringify({ ...CONFIG, checks: [{ name: 'conta', run: 'echo x >>.ralph/checks' }] }) }, (repository) => {
      stop(repository, 'review-quota');
      const output = finish(repository);
      assert.match(output, /Retomando a fase 1 pela revisão/);
      assert.deepEqual([repository.agentRuns(), repository.reviews()], [1, 2]);
      assert.equal(repository.read('.ralph/checks'), 'x\n');
      // The checks ran before the stop, and the resumed review still knows it.
      assert.match(repository.reviewPrompt(2), /já passaram neste mesmo código:\n\n- `echo x/);
      // The report of the first run still describes the phase.
      assert.match(repository.git('config', '--get', 'branch.feat/phases.description'), /exemplo/);
      assert.match(repository.read('.ralph/reports/phases-1.md'), /pronto/);
    }));

  it('na revisão, com um arquivo mudado à mão: confere de novo antes', () =>
    withRepository(FILES, (repository) => {
      stop(repository, 'review-quota');
      repository.write('app.ts', "import 'next';\n// à mão\n");
      assert.match(finish(repository), /Retomando a fase 1 pelas checagens/);
      assert.equal(repository.agentRuns(), 1);
      assert.match(repository.git('show', 'HEAD:app.ts'), /à mão/);
    }));

  it('mudar a configuração com a fase parada é recusado, sem perder nada', () =>
    withRepository(FILES, (repository) => {
      stop(repository, 'review-quota');
      repository.write('torvik.config.json', JSON.stringify({ ...CONFIG, limits: { attempts: 5 } }));
      const { code, output } = repository.loop();
      assert.equal(code, 1);
      assert.match(output, /torvik\.config\.json mudou depois que a fase parou/);
      assert.ok(has(repository, 'feature.spec.ts'));
    }));

  it('nas checagens, mesmo com o processo morto à força', async () => {
    const checks = [{ name: 'espera', run: 'touch .ralph/checking; while [ ! -f .ralph/go ]; do sleep 0.1; done' }];
    const repository = createRepository({ ...FILES, 'torvik.config.json': JSON.stringify({ ...CONFIG, checks }) });
    try {
      assert.equal(repository.vik(['run', DOC]).code, 0);
      await until(() => has(repository, '.ralph/checking'), 'a checagem começar');
      process.kill(Number(repository.read('.ralph/current').trim().split('-').at(-1)), 'SIGKILL');
      repository.write('.ralph/go', '');
      await until(() => repository.vik(['ps']).output.includes('Nenhuma execução'), 'perceber que morreu');
      assert.match(finish(repository), /Retomando a fase 1 pelas checagens/);
      assert.deepEqual([repository.agentRuns(), repository.reviews()], [1, 1]);
    } finally {
      repository.write('.ralph/go', '');
      repository.remove();
    }
  });

  for (const [name, isEdited, step, reviews] of [
    ['nas checagens finais: a revisão não se repete', false, 'checagens finais', 1],
    ['nas checagens finais, com um arquivo mudado à mão: confere e revisa de novo', true, 'checagens\\.', 2],
  ])
    it(name, async () => {
      const checks = [{ name: 'e2e', run: 'touch .ralph/checking; while [ ! -f .ralph/go ]; do sleep 0.1; done', when: 'last-phase' }];
      const repository = createRepository({ ...FILES, 'torvik.config.json': JSON.stringify({ ...CONFIG, checks }) });
      try {
        assert.equal(repository.vik(['run', DOC]).code, 0);
        await until(() => has(repository, '.ralph/checking'), 'a checagem final começar');
        process.kill(Number(repository.read('.ralph/current').trim().split('-').at(-1)), 'SIGKILL');
        repository.write('.ralph/go', '');
        await until(() => repository.vik(['ps']).output.includes('Nenhuma execução'), 'perceber que morreu');
        if (isEdited) repository.write('app.ts', "import 'next';\n// à mão\n");
        assert.match(finish(repository), new RegExp(`Retomando a fase 1 pelas ${step}`));
        assert.deepEqual([repository.agentRuns(), repository.reviews()], [1, reviews]);
      } finally {
        repository.write('.ralph/go', '');
        repository.remove();
      }
    });

  it('na implementação, mesmo com o processo morto à força', async () => {
    const repository = createRepository(FILES);
    try {
      assert.equal(repository.vik(['run', DOC], { FAKE_MODE: 'slow-half' }).code, 0);
      await until(() => has(repository, 'novo.txt'), 'o agente escrever');
      process.kill(Number(repository.read('.ralph/current').trim().split('-').at(-1)), 'SIGKILL');
      await until(() => repository.vik(['ps']).output.includes('Nenhuma execução'), 'perceber que morreu');
      const output = finish(repository);
      assert.match(output, /Encerrando o agente que ficou da execução anterior/);
      assert.match(output, /Retomando a fase 1 pela implementação/);
      // The one left behind did not get to write its last file.
      repository.write('.ralph/go', '');
      await sleep(500);
      assert.equal(repository.read('feature.spec.ts'), 'x\n');
      assert.equal(repository.git('status', '--porcelain'), '');
      assert.match(repository.git('ls-tree', '--name-only', 'HEAD'), /^novo\.txt$/m);
    } finally {
      repository.write('.ralph/go', '');
      repository.remove();
    }
  });

  it('a tentativa interrompida continua com o mesmo número; depois de 3 falhas, a conta recomeça', () =>
    withRepository(FILES, (repository) => {
      stop(repository, 'review-quota');
      stop(repository, 'review-quota');
      repository.write('red.flag', '');
      stop(repository, 'red');
      finish(repository, { FAKE_MODE: 'fix-red' });
      const db = openDatabase(repository.database);
      const rows = db.prepare('SELECT run_id, number, status FROM attempts ORDER BY id').all().map((row) => Object.values(row));
      db.close();
      assert.deepEqual(rows, [
        [1, 1, 'stopped'],
        [2, 1, 'stopped'],
        [3, 1, 'rejected'],
        [3, 2, 'rejected'],
        [3, 3, 'rejected'],
        [4, 1, 'approved'],
      ]);
    }));
});
