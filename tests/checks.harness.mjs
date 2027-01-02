import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { describe, it } from 'node:test';

import { phases } from './loop-support.mjs';
import { CONFIG, ROOT, withRepository } from './support.mjs';

const LOG = '.ralph/order.log';
const append = (text) => `echo ${text} >>${LOG}`;
const TWO_PHASES = {
  '.harness/phases.md':
    '## Fase 1: um\n\nDependências aprovadas: nenhuma.\n\n## Fase 2: dois\n\nDependências aprovadas: nenhuma.\n',
};
const withConfig = (changes, files = phases()) => ({
  ...files,
  'torvik.config.json': JSON.stringify({ ...CONFIG, ...changes }),
});
const linesOf = (repository) => repository.read(LOG).trim().split('\n');

describe('checagens da configuração', () => {
  it('rodam na ordem, e a de last-phase só no fim da última fase', () => {
    const checks = [
      { name: 'primeira', run: append('a') },
      { name: 'e2e', run: append('e2e'), when: 'last-phase' },
      { name: 'segunda', run: append('b') },
    ];
    withRepository(withConfig({ checks }, TWO_PHASES), (repository) => {
      const { code, output } = repository.loop();
      assert.equal(code, 0, output);
      assert.deepEqual(linesOf(repository), ['a', 'b', 'a', 'b', 'e2e']);
    });
  });
  it('citar o comando na fase não antecipa a de last-phase', () => {
    const run = append('e2e');
    const document = TWO_PHASES['.harness/phases.md'].replace('um\n', `um\n\nRode \`${run}\`.\n`);
    const checks = [{ name: 'e2e', run, when: 'last-phase' }];
    withRepository(withConfig({ checks }, { '.harness/phases.md': document }), (repository) => {
      const { code, output } = repository.loop();
      assert.equal(code, 0, output);
      assert.deepEqual(linesOf(repository), ['e2e']);
    });
  });
  it('a de last-phase espera o revisor: reprovada por ele, a fase não a roda', () => {
    const checks = [{ name: 'e2e', run: append('e2e'), when: 'last-phase' }];
    withRepository(withConfig({ checks: [{ name: 'testes', run: 'test ! -f red.flag' }, ...checks] }), (repository) => {
      const { code, output } = repository.loop({ FAKE_MODE: 'third-time' });
      assert.equal(code, 0, output);
      assert.deepEqual([repository.agentRuns(), repository.reviews()], [3, 2]);
      assert.deepEqual(linesOf(repository), ['e2e']);
    });
  });
  it('a de last-phase que falha devolve a fase ao agente, e a correção passa por tudo de novo', () => {
    const checks = [
      { name: 'testes', run: append('testes') },
      { name: 'e2e', run: 'test ! -f red.flag', when: 'last-phase' },
    ];
    withRepository(withConfig({ checks }), (repository) => {
      const { code, output } = repository.loop({ FAKE_MODE: 'guided' });
      assert.equal(code, 0, output);
      assert.ok(output.includes('checagens finais falharam'), output);
      assert.deepEqual([repository.agentRuns(), repository.reviews()], [2, 2]);
      assert.ok(repository.prompts()[1].includes('Falhou: test ! -f red.flag'), repository.prompts()[1]);
      assert.deepEqual(linesOf(repository), ['testes', 'testes']);
      assert.equal(repository.commits(), 1);
      assert.ok(repository.panel().includes('checagem: test ! -f red.flag falhou'), repository.panel());
    });
  });
  it('a que falha reprova a fase, mesmo no meio de um pipe', () => {
    const checks = [{ name: 'tipos', run: 'false | cat' }];
    withRepository(withConfig({ checks, limits: { attempts: 1 } }), (repository) => {
      const { code, output } = repository.loop();
      assert.equal(code, 1, output);
      assert.equal(repository.commits(), 0);
      assert.ok(repository.panel().includes('checagem: false | cat falhou'), repository.panel());
    });
  });
  it('com as fases já prontas, a de last-phase roda no fim e pode barrar', () => {
    const checks = [{ name: 'e2e', run: 'test ! -f .ralph/quebrado', when: 'last-phase' }];
    withRepository(withConfig({ checks }), (repository) => {
      assert.equal(repository.loop().code, 0);
      repository.write('.ralph/quebrado', '');
      const { code, output } = repository.loop();
      assert.equal(code, 1, output);
      assert.ok(output.includes('a checagem e2e falhou no fim'), output);
    });
  });
  it('sem nenhuma, avisa e segue', () =>
    withRepository(withConfig({ checks: [] }), (repository) => {
      const { code, output } = repository.loop();
      assert.equal(code, 0, output);
      assert.ok(output.includes('nenhuma checagem configurada'), output);
    }));
  it('avisa quando o projeto tem test:e2e fora da lista', () => {
    const scripts = { lint: 'true', test: 'true', build: 'true', 'test:e2e': 'true' };
    const manifest = JSON.stringify({ scripts, dependencies: { next: '^15.0.0' } });
    const e2e = { name: 'ponta a ponta', run: 'npm run test:e2e', when: 'last-phase' };
    const warning = 'o projeto tem test:e2e';
    for (const [checks, expected] of [[CONFIG.checks, true], [[...CONFIG.checks, e2e], false]])
      withRepository({ ...withConfig({ checks }), 'package.json': manifest }, (repository) => {
        const { code, output } = repository.loop();
        assert.equal(code, 0, output);
        assert.equal(output.includes(warning), expected, output);
      });
  });
  it('o agente não pode enfraquecer a configuração', () =>
    withRepository(phases(), (repository) => {
      const { code, output } = repository.loop({ FAKE_MODE: 'weaken' });
      assert.equal(code, 1, output);
      assert.ok(output.includes('o harness foi alterado'), output);
      assert.equal(repository.commits(), 0);
    }));
  it('chegam ao agente como permissão', () => {
    const checks = [
      { name: 'testes', run: 'make test' },
      { name: 'e2e', run: 'make e2e', when: 'last-phase' },
    ];
    withRepository(withConfig({ checks }), (repository) => {
      repository.loop();
      const args = repository.agentArgs();
      const valueOf = (flag) => JSON.parse(args[args.indexOf(flag) + 1]);
      const { allow } = valueOf('--settings').permissions;
      assert.ok(allow.includes('Bash(make test)') && allow.includes('Bash(make e2e)'));
      assert.ok(allow.includes('Bash(make e2e:*)') && !allow.includes('Bash(make test:*)'));
    });
  });
  it('o revisor sabe quais já passaram, quais não rodaram e quais vêm depois', () => {
    const checks = [
      { name: 'testes', run: 'true testes' },
      { name: 'web', run: 'true web', paths: ['web'] },
      { name: 'e2e', run: 'true e2e', when: 'last-phase' },
    ];
    const passed = (...runs) => ['Checagens que já passaram neste mesmo código:', '', ...runs.map((run) => `- \`${run}\``)].join('\n');
    const skipped = (...runs) => ['Checagens que não rodaram nesta fase:', '', ...runs.map((run) => `- \`${run}\``)].join('\n');
    const later = '- `true e2e`';
    withRepository(withConfig({ checks }, TWO_PHASES), (repository) => {
      const { code, output } = repository.loop();
      assert.equal(code, 0, output);
      const start = (phase) => `Revise a fase ${phase} do documento .harness/phases.md.`;
      assert.equal(repository.reviewPrompt(1).trim(), [start(1), passed('true testes'), skipped('true web', 'true e2e')].join('\n\n'));
      assert.equal(repository.reviewPrompt(2).trim(), [start(2), passed('true testes'), skipped('true web'), 'Checagens que rodam depois da sua aprovação:', later].join('\n\n'));
    });
  });
  it('sem checagens, o revisor sabe que precisa rodar os testes', () =>
    withRepository(withConfig({ checks: [] }), (repository) => {
      assert.equal(repository.loop().code, 0);
      assert.match(repository.reviewPrompt(1), /não tem checagens: rode os testes da fase/);
    }));
});

describe('setup da configuração', () => {
  it('roda uma vez, na ordem, antes das checagens', () => {
    const setup = [append('banco'), append('seed')];
    const checks = [{ name: 'testes', run: append('testes') }];
    withRepository(withConfig({ setup, checks }), (repository) => {
      const { code, output } = repository.loop();
      assert.equal(code, 0, output);
      assert.deepEqual(linesOf(repository), ['banco', 'seed', 'testes']);
    });
  });
  it('recebe vazias as chaves de produção', () => {
    const setup = ['test -z "$SUPABASE_URL"'];
    withRepository(withConfig({ setup }), (repository) => {
      const { code, output } = repository.loop({ SUPABASE_URL: 'https://producao.example' });
      assert.equal(code, 0, output);
    });
  });
  for (const [name, command, message] of [
    ['que falha', 'echo sem docker; exit 3', 'o setup falhou'],
    ['que altera o projeto', 'echo x >novo.txt', 'o setup alterou arquivos do projeto'],
  ])
    it(`${name} para antes de chamar o agente`, () =>
      withRepository(withConfig({ setup: [command, append('depois')] }), (repository) => {
        const { code, output } = repository.loop();
        assert.equal(code, 1, output);
        assert.ok(output.includes(message), output);
        assert.equal(repository.agentRuns(), 0);
      }));
});

it('config.mjs recusa um pedido desconhecido', () =>
  assert.throws(
    () => execFileSync('node', [path.join(ROOT, 'core/config.mjs'), 'x'], { stdio: 'pipe' }),
    /uso: config\.mjs/,
  ));

describe('teste que comprova a fase', () => {
  for (const [file, isTest] of [['soma.test.js', true], ['soma.spec.mjs', true], ['Soma.test.jsx', true], ['soma.js', false]])
    it(`${file} ${isTest ? 'vale' : 'não vale'}`, () =>
      withRepository(phases(), (repository) => {
        const { code, output } = repository.loop({ FAKE_TEST: file, RALPH_MAX_ATTEMPTS: '1' });
        assert.equal(code, isTest ? 0 : 1, output);
        assert.equal(/sem teste/.test(output), !isTest, output);
      }));
});
