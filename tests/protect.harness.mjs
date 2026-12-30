import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { check, DONE, phases, stopped } from './loop-support.mjs';
import { CONFIG, ROOT, runHook, withRepository } from './support.mjs';

const PROTECT = {
  paths: ['infra', 'src/legacy/', 'app/[id]/page.tsx'],
  commands: ['terraform apply', 'prisma migrate reset', './deploy.sh'],
};
const LOOP = { RALPH_LOOP: '1', RALPH_PROTECT: JSON.stringify(PROTECT) };

const call = (tool_name, tool_input, env = LOOP) =>
  runHook('pre-tool-use.mjs', { tool_name, tool_input }, env);

function checkAll(tool, field, blocked, allowed) {
  for (const target of blocked)
    it(`bloqueia: ${tool} ${target}`, () => {
      const { status, stderr } = call(tool, { [field]: target });
      assert.equal(status, 2);
      assert.match(stderr, /configuração do projeto/);
    });
  for (const target of allowed)
    it(`permite: ${tool} ${target}`, () => {
      const { status, stderr } = call(tool, { [field]: target });
      assert.equal(status, 0, stderr);
    });
}

describe('protect no hook', () => {
  checkAll(
    'Bash',
    'command',
    [
      'terraform apply',
      'cd x && FOO=1 terraform  apply -auto-approve',
      'bash -c "terraform apply"',
      '/usr/bin/terraform apply',
      'npx prisma migrate reset --force',
      'npx prisma@6 migrate reset',
      './deploy.sh prod',
      'echo x > infra/main.tf',
      'echo x >infra/main.tf',
      'rm -r ./infra',
      `cp a ${ROOT}/infra/a`,
      "sed -i s/a/b/ 'app/[id]/page.tsx'",
      'mv a src/legacy/a',
    ],
    [
      'terraform plan',
      'npx prisma migrate dev',
      'cat infra/main.tf',
      'echo x > src/infra/a',
      'echo x > infrastructure.md',
      'rm app/i/page.tsx',
    ],
  );
  checkAll(
    'Edit',
    'file_path',
    ['infra/main.tf', 'infra', 'src/legacy/a.ts', `${ROOT}/infra/x`, './infra/x', 'app/[id]/page.tsx'],
    ['infrastructure.md', 'src/new.ts'],
  );
  checkAll('Read', 'file_path', [], ['infra/main.tf']);

  it('os bloqueios fixos valem com o protect vazio', () => {
    for (const RALPH_PROTECT of ['', '{"paths":[],"commands":[],"blankEnv":[]}'])
      for (const command of ['supabase db push', 'vercel --prod', 'cat .env'])
        assert.equal(call('Bash', { command }, { RALPH_LOOP: '1', RALPH_PROTECT }).status, 2);
  });
  it('bloqueia tudo se não consegue ler as proteções', () =>
    assert.equal(call('Bash', { command: 'ls' }, { RALPH_LOOP: '1', RALPH_PROTECT: '{' }).status, 2));
  it('o torvik.config.json não pode ser alterado no loop', () => {
    assert.equal(call('Edit', { file_path: 'torvik.config.json' }).status, 2);
    assert.equal(call('Bash', { command: 'echo {} > torvik.config.json' }).status, 2);
    assert.equal(call('Read', { file_path: 'torvik.config.json' }).status, 0);
  });
});

describe('protect no loop', () => {
  const withProtect = (protect, files = {}) => ({
    ...phases(),
    ...files,
    'torvik.config.json': JSON.stringify({ ...CONFIG, protect }),
  });

  it('caminho protegido alterado por fora do hook para', () =>
    check('protected', stopped('um caminho protegido foi alterado'),
      withProtect({ paths: ['infra'] }, { 'infra/main.tf': 'a\n' })));
  it('vê também arquivo ignorado pelo Git', () =>
    check('protected', stopped('um caminho protegido foi alterado'),
      withProtect({ paths: ['infra/'] }, { 'infra/a': '', '.gitignore': 'infra/main.tf\n' })));
  it('sem proteção, a mesma mudança passa', () =>
    check('protected', DONE, withProtect({}, { 'infra/main.tf': 'a\n' })));
  it('caminho que não existe gera aviso', () =>
    check('pass', { ...DONE, message: 'o caminho protegido infar não existe' }, withProtect({ paths: ['infar'] })));
  it('blankEnv acrescenta às variáveis que já chegam vazias', () =>
    withRepository(withProtect({ blankEnv: ['DATABASE_URL'] }), (repository) => {
      const { code, output } = repository.loop({
        FAKE_MODE: 'blank-env',
        DATABASE_URL: 'producao',
        RESEND_API_KEY: 'chave',
      });
      assert.equal(code, 0, output);
    }));
  it('migration existente do Prisma alterada para', () =>
    check('prisma-migration', stopped('migration existente'), {
      ...phases(),
      'prisma/migrations/1_init/migration.sql': 'select 1;\n',
    }));
});
