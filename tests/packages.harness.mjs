import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { namesInView, parseRoadmap } from '../core/roadmap-index.mjs';
import { roadmapOf, withPackages } from './roadmap-support.mjs';
import { createRepository, ROADMAP, withRepository } from './support.mjs';
import { openWebhook } from './webhook-support.mjs';

const FEATURES = [['alfa', '—'], ['beta', '—'], ['gama', '1']];
const FAIL_BETA = { FAKE_FAIL: '.harness/specs/fases-beta.md', RALPH_MAX_ATTEMPTS: '1' };

/** alfa and beta came together; gama came later. */
function packed(packages = { alfa: 1, gama: 2 }) {
  const files = roadmapOf(FEATURES);
  files[ROADMAP] = withPackages(files[ROADMAP], packages);
  return files;
}

const includes = (text, ...parts) => {
  for (const part of parts) assert.ok(text.includes(part), `faltou "${part}" em:\n${text}`);
};

const viewOf = (packs, delivered) =>
  namesInView(
    packs.map((pack, index) => ({ name: index + 1, pack })),
    ({ name }) => delivered.includes(name),
  );

describe('pacotes do roadmap', () => {
  it('mostra inteiro o pacote com pendência e esconde o entregue', () => {
    assert.deepEqual(viewOf([1, 1, 2, 2], [1]), [1, 2, 3, 4]);
    assert.deepEqual(viewOf([1, 1, 2, 2], [1, 2]), [3, 4]);
    assert.deepEqual(viewOf([1, 1, 2, 2], [1, 3, 4]), [1, 2]);
    assert.deepEqual(viewOf([1, 1, 2, 2], [1, 2, 3, 4]), [3, 4]);
  });

  it('as linhas sem pacote formam um só', () => {
    assert.deepEqual(viewOf([null, null, 1], [1, 2]), [3]);
    assert.deepEqual(viewOf([null, null, 1], [1]), [1, 2, 3]);
    const text = withPackages(roadmapOf(FEATURES)[ROADMAP], { gama: 1 });
    assert.deepEqual(parseRoadmap(ROADMAP, text).map(({ pack }) => pack), [null, null, 1]);
  });

  it('o pacote concluído fica até o fim da execução e sai na seguinte', () =>
    withRepository(packed(), (repository) => {
      repository.roadmap(FAIL_BETA);
      includes(repository.panel(), '📦 2/3 funcionalidades', ' 1  Alfa', ' 2  Beta', ' 3  Gama');

      repository.git('switch', '-q', 'main');
      const { code, output } = repository.roadmap({ FAKE_MODE: 'fix-build' });
      assert.equal(code, 0, output);
      const during = repository.panel();
      includes(during, '📦 2/2 funcionalidades', '✅  1  Alfa', '✅  2  Beta');
      assert.doesNotMatch(during, /Gama/);

      repository.git('switch', '-q', 'main');
      assert.equal(repository.roadmap().code, 0);
      const panel = repository.panel();
      includes(panel, '📦 1/1 funcionalidades', '📋 1/1 tarefas', '✅  3  Gama', 'Funcionalidade   1/1 · Gama');
      assert.doesNotMatch(panel, /Alfa|Beta/);
    }));

  it('o aviso conta só as funcionalidades do painel', async () => {
    const webhook = await openWebhook();
    const repository = createRepository(packed());
    try {
      repository.roadmap({ FAKE_FAIL: '.harness/specs/fases-gama.md', RALPH_MAX_ATTEMPTS: '1' });
      repository.git('switch', '-q', 'main');
      const { code, output } = repository.roadmap({ ...webhook.env, FAKE_MODE: 'fix-build' });
      assert.equal(code, 0, output);
      const bodyOf = (wanted) => webhook.received().find(({ body }) => body.type === wanted).body;
      const { number, total } = bodyOf('feature.completed').feature;
      assert.deepEqual({ number, total }, { number: 1, total: 1 });
      const end = JSON.stringify(bodyOf('run.completed'));
      assert.match(end, /Entregues\D+1 de 1\b/);
      assert.match(end, /Roadmap concluído: 1 funcionalidade\b/);
    } finally {
      repository.remove();
    }
  });

  it('o tvk status segue o mesmo filtro, e --all mostra tudo', () =>
    withRepository(packed(), (repository) => {
      repository.roadmap();
      repository.git('switch', '-q', 'main');
      const short = repository.vik(['status']).output;
      includes(short, ' 3  Gama', 'Já entregues em outros pacotes: 2.');
      assert.doesNotMatch(short, /Alfa|Beta/);
      const full = repository.vik(['status', '--all']).output;
      includes(full, ' 1  Alfa', ' 2  Beta', ' 3  Gama');
      assert.doesNotMatch(full, /outros pacotes/);
    }));

  it('o subtítulo do pacote continua no roadmap depois da entrega', () =>
    withRepository(packed(), (repository) => {
      repository.roadmap();
      assert.match(repository.read(ROADMAP), /^### Pacote 1: alfa$[\s\S]*^### Pacote 2: gama$/m);
      assert.equal(parseRoadmap(ROADMAP, repository.read(ROADMAP)).filter(({ status }) => status.startsWith('entregue')).length, 3);
    }));
});
