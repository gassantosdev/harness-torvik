import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { check, DONE, phases, stopped } from './loop-support.mjs';
import { withRepository } from './support.mjs';

describe('guardas da refatoração', () => {
  const withRemoval = {
    '.harness/phases.md': `${phases()['.harness/phases.md']}Dependências removidas: \`next\`.\n`,
  };

  it('atualização aprovada passa', () => check('upgrade', DONE, phases('`next@16`.')));
  it('atualização sem aprovação para', () => check('upgrade', stopped('next@^16.5.3 fora da lista')));
  it('versão diferente da aprovada para', () =>
    check('wrong-upgrade', stopped('next@^17.0.0 fora da lista'), phases('`next@16`.')));
  it('remoção aprovada passa', () => check('remove', DONE, withRemoval));
  it('remoção sem aprovação para', () => check('remove', stopped('next removida sem aprovação')));
  it('design alterado para', () =>
    check('design', stopped('o harness ou o documento'), {
      ...phases(),
      '.harness/design/README.md': 'design\n',
    }));
  it('migration existente alterada para', () =>
    check('migration', stopped('migration existente'), {
      ...phases(),
      'supabase/migrations/1_init.sql': 'select 1;\n',
    }));
  it('o AGENTS.md que o next dev grava não para o loop nem entra no commit', () => check('next-dev', {
      ...DONE,
      also: ({ git }) => assert.equal(git('ls-files', 'AGENTS.md'), ''),
    }));
  it('lib que ficou sem uso reprova a fase', () =>
    check('unused', stopped('falhou 3 vezes', 3)));
  it('instala as dependências do lock da branch, uma vez por lock', () => {
    const lock = {
      lockfileVersion: 3,
      requires: true,
      packages: {
        '': { dependencies: { lib: 'file:vendor/lib' } },
        'node_modules/lib': { resolved: 'vendor/lib', link: true },
        'vendor/lib': { version: '1.0.0' },
      },
    };
    const files = {
      ...phases(),
      '.gitignore': 'node_modules/\n',
      'app.ts': "import 'lib';\n",
      'package.json': JSON.stringify({
        scripts: { lint: 'true', test: 'test -e node_modules/lib', build: 'true' },
        dependencies: { lib: 'file:vendor/lib' },
      }),
      'package-lock.json': JSON.stringify(lock),
      'vendor/lib/package.json': '{"name":"lib","version":"1.0.0"}',
    };
    withRepository(files, (repository) => {
      const first = repository.loop();
      assert.equal(first.code, 0, first.output);
      assert.ok(first.output.includes('npm ci'), first.output);
      const second = repository.loop();
      assert.equal(second.code, 0, second.output);
      assert.ok(!second.output.includes('npm ci'), second.output);
    });
  });
  it('as chaves de produção chegam vazias ao agente', () =>
    withRepository(phases(), (repository) => {
      const { code, output } = repository.loop({
        FAKE_MODE: 'production-env',
        SUPABASE_URL: 'https://producao.example',
        RESEND_API_KEY: 'chave',
      });
      assert.equal(code, 0, output);
    }));
});
