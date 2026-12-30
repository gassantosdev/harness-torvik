import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { phases } from './loop-support.mjs';
import { CONFIG, withRepository } from './support.mjs';

const configOf = (git, roadmap = CONFIG.tasks.roadmap) =>
  JSON.stringify({ ...CONFIG, tasks: { roadmap }, git });
const phase = (name) => `# Fases: ${name}\n\n## Fase 1: ${name}\n\nDependências aprovadas: nenhuma.\n`;
const SPECS = 'docs/specs';
/** Two independent features, with versioned documents. */
const roadmapFiles = (git) => ({
  'torvik.config.json': configOf(git, `${SPECS}/roadmap.md`),
  [`${SPECS}/roadmap.md`]: [
    '| # | Funcionalidade | Resumo | Depende de | Fases | Status |',
    '|---|---|---|---|---|---|',
    '| 1 | alfa | a | — | [fases](fases-alfa.md) | aprovada |',
    '| 2 | beta | b | — | [fases](fases-beta.md) | aprovada |',
    '',
  ].join('\n'),
  [`${SPECS}/fases-alfa.md`]: phase('alfa'),
  [`${SPECS}/fases-beta.md`]: phase('beta'),
});
const run = (repository, command = 'loop', env = {}) => {
  const { code, output } = repository[command](env);
  assert.equal(code, 0, output);
  return output;
};
const committedFiles = ({ git }) => git('show', '--name-only', '--format=').trim().split('\n');

describe('git.branch', () => {
  it('dá nome à branch, e o loop a reconhece ao retomar', () =>
    withRepository(
      { ...phases(), 'torvik.config.json': configOf({ branch: 'time/{feature}-ia' }) },
      (repository) => {
        run(repository);
        assert.equal(repository.branch(), 'time/phases-ia');
        repository.git('switch', '-q', 'main');
        assert.ok(run(repository).includes('já commitada, pulando'));
        assert.equal(repository.agentRuns(), 1);
      },
    ));
  it('vale no roadmap, que reconhece o que já foi entregue', () =>
    withRepository(roadmapFiles({ branch: 'feature/{feature}' }), (repository) => {
      run(repository, 'roadmap');
      assert.match(repository.git('branch', '--list', 'feature/*'), /feature\/alfa\s[\s\S]*feature\/beta/);
      assert.match(repository.status(), /entregue em feature\/alfa/);
      run(repository, 'roadmap');
      assert.equal(repository.agentRuns(), 2);
    }));
  it('nome que o Git recusa para antes de chamar o agente', () =>
    withRepository(
      { ...phases(), 'torvik.config.json': configOf({ branch: 'a..{feature}' }) },
      (repository) => {
        const { code, output } = repository.loop();
        assert.equal(code, 1);
        assert.ok(output.includes('nome de branch inválido: a..phases'), output);
        assert.equal(repository.agentRuns(), 0);
      },
    ));
});

describe('git.visible: true', () => {
  const versioned = (repository, files) => {
    repository.write('.git/info/exclude', '');
    for (const [file, content] of Object.entries(files)) repository.write(file, content);
    repository.git('add', '-A');
    repository.git('commit', '-qm', 'harness versionado');
  };

  it('aceita o harness versionado e leva o status no commit da fase', () =>
    withRepository(phases(), (repository) => {
      versioned(repository, { 'CLAUDE.md': 'regras\n' });
      run(repository);
      const files = committedFiles(repository);
      assert.ok(files.includes('.harness/phases.md') && files.includes('feature.spec.ts'), files);
      assert.ok(!files.some((file) => file.startsWith('.ralph')), files);
      assert.equal(repository.git('status', '--porcelain'), '');
      assert.equal(repository.commits(), 1);
    }));
  it('roadmap com documentos versionados entrega tudo sem sobrar mudança', () =>
    withRepository(roadmapFiles({}), (repository) => {
      run(repository, 'roadmap');
      assert.equal(repository.git('status', '--porcelain'), '');
      assert.equal(repository.read(`${SPECS}/roadmap.md`).match(/entregue em/g).length, 2);
      repository.git('switch', '-q', 'main');
      run(repository, 'roadmap');
      assert.equal(repository.agentRuns(), 2);
    }));
  for (const [name, files, expected] of [
    ['versionado volta ao que era', { 'AGENTS.md': 'regras\n' }, 'regras\n'],
    ['novo não entra no commit', {}, null],
  ])
    it(`AGENTS.md gravado na sessão: ${name}`, () =>
      withRepository(phases(), (repository) => {
        versioned(repository, { 'x.txt': '', ...files });
        const output = run(repository, 'loop', { FAKE_MODE: 'next-dev' });
        assert.ok(output.includes('a mudança em AGENTS.md foi desfeita'), output);
        assert.ok(!committedFiles(repository).includes('AGENTS.md'));
        if (expected) assert.equal(repository.read('AGENTS.md'), expected);
        else assert.throws(() => repository.read('AGENTS.md'));
        assert.equal(repository.git('status', '--porcelain'), '');
      }));
  it('avisa se o clone ainda esconde o harness', () =>
    withRepository(phases(), (repository) =>
      assert.match(run(repository), /git\.visible é true, mas .*info\/exclude ainda esconde: \/\.harness\//)));
  it('para se o clone esconde um documento versionado', () =>
    withRepository(phases(), (repository) => {
      repository.git('add', '-f', '.harness/phases.md');
      repository.git('commit', '-qm', 'documento');
      const { code, output } = repository.loop();
      assert.equal(code, 1);
      assert.ok(output.includes('esconde arquivos que estão versionados'), output);
      assert.equal(repository.agentRuns(), 0);
    }));
  it('.ralph versionado para', () =>
    withRepository(phases(), (repository) => {
      versioned(repository, { '.ralph/x': '' });
      const { code, output } = repository.loop();
      assert.equal(code, 1);
      assert.ok(output.includes('versionados: .ralph/x'), output);
    }));
});

describe('git.visible: false', () => {
  /** The configuration is local too, as the rest of the harness. */
  const hidden = (files, check) =>
    withRepository(files, (repository) => {
      repository.git('rm', '-q', '--cached', 'torvik.config.json');
      repository.git('commit', '-qm', 'configuração local');
      check(repository);
    });

  it('esconde a configuração e entrega só o código', () =>
    hidden({ ...phases(), 'torvik.config.json': configOf({ visible: false }) }, (repository) => {
      run(repository);
      assert.deepEqual(committedFiles(repository), ['feature.spec.ts']);
      assert.equal(repository.git('status', '--porcelain'), '');
    }));
  it('vale também quando o roadmap é o primeiro a rodar', () => {
    const files = Object.fromEntries(
      Object.entries(roadmapFiles({})).map(([file, text]) => [file.replace(SPECS, '.harness/specs'), text]),
    );
    files['torvik.config.json'] = configOf({ visible: false });
    hidden(files, (repository) => {
      run(repository, 'roadmap');
      assert.deepEqual(committedFiles(repository), ['feature.spec.ts']);
    });
  });
  it('configuração versionada para e diz o que fazer', () =>
    withRepository({ ...phases(), 'torvik.config.json': configOf({ visible: false }) }, (repository) => {
      const { code, output } = repository.loop();
      assert.equal(code, 1);
      assert.ok(output.includes('versionados: torvik.config.json. Tire-os do Git'), output);
      assert.equal(repository.agentRuns(), 0);
    }));
});
