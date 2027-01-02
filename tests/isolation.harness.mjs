import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { check, DONE, phases } from './loop-support.mjs';
import { CONFIG, withRepository } from './support.mjs';

describe('isolamento', () => {
  const LOCAL = JSON.stringify({ ...CONFIG, git: { visible: false } });
  const withCommit = {
    '.harness/phases.md': `${phases()['.harness/phases.md']}Commit: \`chore(deps): upgrade next to v16\`\n`,
  };

  it('o commit não leva arquivo, marca nem documento do harness', () =>
    check(
      'pass',
      {
        ...DONE,
        also: ({ git }) => {
          assert.equal(git('log', '-1', '--format=%B').trim(), 'chore(deps): upgrade next to v16');
          assert.equal(git('show', '--name-only', '--format=').trim(), 'feature.spec.ts');
          assert.equal(git('status', '--porcelain'), '');
        },
      },
      withCommit,
    ));
  it('harness versionado por engano para antes de chamar o agente', () =>
    withRepository({ ...phases(), 'torvik.config.json': LOCAL }, (repository) => {
      repository.git('add', '-f', '.harness/phases.md');
      repository.git('commit', '-qm', 'engano');
      const { code, output } = repository.loop();
      assert.equal(code, 1);
      assert.ok(output.includes('arquivos do harness versionados'), output);
      assert.equal(repository.agentRuns(), 0);
    }));
  it('arquivos do agy: locais quando o projeto não os versiona, e aceitos quando sim', () =>
    withRepository({ ...phases(), 'torvik.config.json': LOCAL, '.agents/rules/time.md': 'regra' }, (repository) => {
      // As in a project that hides the harness.
      repository.git('rm', '-rq', '--cached', '.claude', '.harness', 'torvik.config.json', '--ignore-unmatch');
      repository.git('commit', '-qm', 'local');
      const { code, output } = repository.loop();
      assert.equal(code, 0, output);
      const excluded = repository.read('.git/info/exclude').split('\n');
      assert.ok(excluded.includes('/GEMINI.md') && !excluded.includes('/.agents/'), excluded.join());
    }));
  it('a descrição do PR não cita o harness nem o custo', () =>
    check('pass', {
      ...DONE,
      also: ({ git }) => {
        const description = git('config', 'branch.feat/phases.description');
        assert.doesNotMatch(description, /harness|ralph|US\$|Custo/i);
      },
    }));
});
