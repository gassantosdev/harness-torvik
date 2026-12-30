import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import { openDatabase } from '../core/database.mjs';
import { parsePhases } from '../core/document.mjs';
import { phases } from './loop-support.mjs';
import { CHAIN, roadmapOf } from './roadmap-support.mjs';
import { CONFIG, createRepository, ROADMAP, withRepository } from './support.mjs';

const HOUR_MS = 3_600_000;
const includes = (panel, ...texts) => {
  for (const text of texts) assert.ok(panel.includes(text), `faltou "${text}" em:\n${panel}`);
};
const change = (repository, sql) => {
  const db = openDatabase(repository.database);
  db.exec(sql);
  db.close();
};

describe('painel', () => {
  it('roadmap retomado: mostra tudo, com o que já foi entregue e as tentativas anteriores', () =>
    withRepository(roadmapOf(CHAIN), (repository) => {
      repository.roadmap({ FAKE_FAIL: '.harness/specs/fases-beta.md', RALPH_MAX_ATTEMPTS: '1' });
      includes(
        repository.panel(),
        '📦 1/2 funcionalidades',
        '📋 1/2 tarefas (+1 a confirmar)',
        ' 50%',
        '✅  1  alfa',
        '❌  2  beta',
        '❌ beta: a fase 1 falhou 1 vezes. O código ficou guardado.\nRode `vik run` para continuar de onde parou.',
      );

      repository.git('switch', '-q', 'main');
      const { code, output } = repository.roadmap({ FAKE_MODE: 'fix-build' });
      assert.equal(code, 0, output);
      includes(
        repository.panel(),
        '📦 2/2 funcionalidades',
        '📋 2/2 tarefas\n',
        ' 100%',
        '✅  1  alfa',
        '✅  2  beta',
        // alfa 0.75, beta 0.50 + 0.75.
        '💰 US$ 2.00',
        '❌  Fase 1 · Tentativa 1 · checagem: npm run build falhou',
        '✅  Fase 1 · Tentativa 2 · Aprovada',
        '✅ Roadmap concluído.',
      );
    }));

  it('roadmap parado pelo usuário guarda o motivo, e mais de uma falha não culpa a última', () =>
    withRepository(roadmapOf([['alfa', '—'], ['beta', '—']]), (repository) => {
      repository.roadmap({ FAKE_MODE: 'quota' });
      includes(repository.panel(), '❌ alfa: ', 'Rode `vik run` para continuar de onde parou.');
      repository.git('switch', '-q', 'main');
      repository.roadmap({ FAKE_MODE: 'red', RALPH_MAX_ATTEMPTS: '1' });
      includes(repository.panel(), '❌ Falharam: alfa, beta.', ' 1  alfa: a fase 1 falhou', ' 2  beta: a fase 1 falhou');
    }));

  it('avisa quando não há para onde notificar', () =>
    withRepository({ ...phases(), '.gitignore': '.env.local\n' }, (repository) => {
      const warning = /sem notificação: defina RALPH_WEBHOOK_URL/;
      const env = { RALPH_NOTIFY_CMD: undefined };
      assert.match(repository.loop(env).output, warning);
      repository.write('.env.local', 'RALPH_WEBHOOK_URL=http://127.0.0.1:9\n');
      repository.git('switch', '-q', 'main');
      repository.write('.harness/phases.md', '## Fase 1: outra\n');
      assert.doesNotMatch(repository.loop(env).output, warning);
      assert.doesNotMatch(repository.loop().output, warning);
    }));

  it('sem o banco saber do que está no Git, a lista ainda sai completa', () =>
    withRepository(roadmapOf(CHAIN), (repository) => {
      repository.roadmap({ FAKE_FAIL: '.harness/specs/fases-beta.md', RALPH_MAX_ATTEMPTS: '1' });
      repository.git('reset', '-q', '--hard');
      repository.git('switch', '-q', 'main');
      change(repository, 'DELETE FROM projects');
      repository.roadmap();
      includes(repository.panel(), '✅  1  alfa', '✅  2  beta', '📋 2/2 tarefas', ' 100%');
    }));

  it('funcionalidade tirada do roadmap sai da lista', () =>
    withRepository(roadmapOf([...CHAIN, ['gama', '—']]), (repository) => {
      repository.roadmap();
      repository.git('switch', '-q', 'main');
      repository.write(ROADMAP, repository.read(ROADMAP).replace(/^\| 3 .*\n/m, ''));
      repository.roadmap();
      const panel = repository.panel();
      // Nothing was left to run, and that is a success.
      includes(panel, '📦 2/2 funcionalidades', '✅ Roadmap concluído.');
      assert.ok(!panel.includes('gama'), panel);
    }));

  it('execução que morreu há dias não soma o tempo parado', () =>
    withRepository(phases(), (repository) => {
      repository.loop({ FAKE_MODE: 'quota' });
      const past = Date.now() - 48 * HOUR_MS;
      change(
        repository,
        `UPDATE runs SET status = 'running', ended_at = NULL, pid = 1, pid_start = 'x', started_at = ${past};
         UPDATE attempts SET status = 'running', ended_at = NULL, started_at = ${past};
         UPDATE steps SET status = 'running', ended_at = NULL, started_at = ${past}`,
      );
      const panel = repository.panel();
      includes(panel, '🕒 00:00:00', '❌ A execução foi interrompida.');

      assert.equal(repository.loop().code, 0);
      assert.doesNotMatch(repository.panel(), /4[78]:\d\d:\d\d/);
    }));

  it('roadmap que para no setup mostra o motivo', async () => {
    const config = JSON.stringify({ ...CONFIG, setup: ['false'] });
    const repository = createRepository({ ...roadmapOf(CHAIN), 'torvik.config.json': config });
    try {
      assert.equal(repository.vik(['run']).code, 0);
      for (let i = 0; i < 100 && !repository.vik(['ps']).output.includes('Nenhuma'); i += 1) await sleep(100);
      const { code, output } = repository.vik(['watch']);
      assert.equal(code, 1);
      includes(output, '❌ alfa: o setup falhou: false', 'Funcionalidade   1/2 · alfa');
    } finally {
      repository.remove();
    }
  });

  it('lê as fases e as tarefas do documento', () => {
    const text = '# X\n\n## Fase 1: um\n\n| 1.1 Criar tela | teste |\n| Tarefa | t |\n\n## Notas\n\n| 9.9 fora | x |\n\n## Fase 10: dez\n| 10.1 A | b |\n';
    assert.deepEqual(parsePhases(text), [
      { n: 1, title: 'um', tasks: [{ id: '1.1', title: 'Criar tela' }] },
      { n: 10, title: 'dez', tasks: [{ id: '10.1', title: 'A' }] },
    ]);
  });
});
