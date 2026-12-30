import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { CHAIN, roadmapOf } from './roadmap-support.mjs';
import { ROADMAP, withRepository } from './support.mjs';

describe('roadmap e histórico do Git', () => {
  it('reconhece o merge com squash, com ou sem a branch', () =>
    withRepository(roadmapOf([['alfa', '—']]), (repository) => {
      repository.roadmap();
      repository.git('switch', '-q', 'main');
      repository.git('merge', '-q', '--squash', 'feat/alfa');
      repository.git('commit', '-qm', 'alfa');
      assert.match(repository.status(), /entregue e na base/);
      repository.git('branch', '-D', 'feat/alfa');
      assert.match(repository.status(), /entregue e na base/);
    }));

  it('um rebase não faz a fase rodar de novo', () =>
    withRepository(roadmapOf([['alfa', '—']]), (repository) => {
      repository.roadmap();
      repository.git('switch', '-q', 'main');
      repository.write('outro.txt', 'x');
      repository.git('add', '-A');
      repository.git('commit', '-qm', 'outro');
      repository.git('rebase', '-q', 'main', 'feat/alfa');
      repository.git('switch', '-q', 'main');
      const { code, output } = repository.roadmap();
      assert.equal(code, 0, output);
      assert.equal(repository.agentRuns(), 1);
    }));

  it('a dependente parte de uma branch que contém a dependência retomada', () => {
    const features = [['alfa', '—'], ['beta', '—'], ['gama', '—'], ['delta', '2']];
    withRepository(roadmapOf(features), (repository) => {
      repository.roadmap({ FAKE_FAIL: '.harness/specs/fases-beta.md' });
      const { code, output } = repository.roadmap({ FAKE_MODE: 'fix-build' });
      assert.equal(code, 0, output);
      repository.git('merge-base', '--is-ancestor', 'feat/beta', 'feat/delta');
    });
  });

  it('nome diferente do arquivo é recusado antes de rodar', () => {
    const files = roadmapOf(CHAIN);
    files[ROADMAP] = files[ROADMAP].replace('`beta`', '`outro-nome`');
    withRepository(files, (repository) => {
      const { code, output } = repository.roadmap();
      assert.equal(code, 1);
      assert.ok(output.includes('o documento é fases-beta.md'), output);
      assert.equal(repository.agentRuns(), 0);
    });
  });
});
