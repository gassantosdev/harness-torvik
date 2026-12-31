import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, it } from 'node:test';

import { check, DONE, phases, stopped } from './loop-support.mjs';
import { CONFIG, ROOT, runHook, withRepository } from './support.mjs';

const PROTECT = {
  paths: ['infra', 'src/legacy/', 'app/[id]/page.tsx'],
  commands: ['terraform apply', 'prisma studio', './deploy.sh'],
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
      'npx prisma studio --port 1',
      'npx prisma@6 studio',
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

describe('o próprio Torvik, no loop', () => {
  const HOME = '/home/teste';
  const PROJECT = '/home/teste/apps/loja';
  const status = (command, env = { RALPH_LOOP: '1' }) =>
    runHook('pre-tool-use.mjs', { tool_name: 'Bash', tool_input: { command } }, {
      HOME,
      XDG_DATA_HOME: '',
      CLAUDE_PROJECT_DIR: PROJECT,
      ...env,
    }).status;
  const fromProject = path.relative(PROJECT, ROOT);

  for (const command of [
    `echo x >${ROOT}/core/loop.sh`,
    `sed -i s/a/b/ ${fromProject}/core/loop.sh`,
    `cd ${path.dirname(fromProject)} && rm -r ${path.basename(ROOT)}/core`,
    `node -e 'require("fs").rmSync("${ROOT}/core/loop.sh")'`,
    'rm ~/.local/share/torvik/torvik.db',
    'sqlite3 $HOME/.local/share/torvik/torvik.db "update runs"',
    'cd ~ && cat .local/share/torvik/torvik.db',
    'npm test && torvik pause',
    // `vik` is the old name: it may still be installed on some machine.
    ...['tvk', 'torvik', 'vik'].flatMap((name) => [
      `${name} run`,
      `FOO=1 npx ${name} run`,
      `sh -c "${name} run"`,
      `bash -c '${name} stop'`,
      `/usr/local/bin/${name} stop`,
    ]),
  ])
    it(`bloqueia: ${command.replaceAll(ROOT, '<torvik>')}`, () => assert.equal(status(command), 2));
  for (const command of [
    'cat src/tvk.ts',
    'cat tvk.md',
    './tvk.md',
    'grep -rn torvik src',
    'mkdir -p src/torvik',
    'ls ~/.local/share/outro',
    `ls ${ROOT}-outro`,
  ])
    it(`permite: ${command.replaceAll(ROOT, '<torvik>')}`, () => assert.equal(status(command), 0));
  it('fora do loop, nada disso é bloqueado', () => assert.equal(status('tvk stop', {}), 0));
  it('a recusa cita o nome atual', () => {
    const env = { RALPH_LOOP: '1', CLAUDE_PROJECT_DIR: PROJECT };
    assert.match(call('Bash', { command: 'vik run' }, env).stderr, /o comando tvk é só do usuário/);
  });

  it('ferramentas de arquivo também não chegam lá', () => {
    for (const tool of ['Read', 'Edit', 'Write'])
      for (const file_path of [`${ROOT}/core/loop.sh`, `${HOME}/.local/share/torvik/torvik.db`]) {
        const env = { RALPH_LOOP: '1', CLAUDE_PROJECT_DIR: PROJECT };
        assert.equal(call(tool, { file_path }, env).status, 2);
      }
  });
  it('um script que chama o tvk é recusado, e a execução segue', () =>
    withRepository(phases(), (repository) => {
      const { code, output } = repository.loop({ FAKE_MODE: 'run-vik' });
      assert.equal(code, 0, output);
      assert.match(repository.read('.ralph/vik.log'), /O tvk não pode ser usado de dentro de uma execução/);
    }));
  for (const mode of ['erase-database', 'change-database'])
    it(`banco alterado durante a sessão para o loop: ${mode}`, () =>
      withRepository(phases(), (repository) => {
        const { code, output } = repository.loop({ FAKE_MODE: mode });
        assert.equal(code, 1);
        assert.match(output, /o banco do Torvik foi alterado durante a sessão/);
        assert.equal(repository.commits(), 0);
      }));
  it('destinatário cadastrado durante a sessão: avisa, e a fase é entregue', () =>
    withRepository(phases(), (repository) => {
      const { code, output } = repository.loop({ FAKE_MODE: 'change-settings' });
      assert.equal(code, 0, output);
      assert.match(output, /aviso: os destinatários dos avisos ou o cadastro do projeto mudaram durante a sessão/);
      assert.equal(repository.commits(), 1);
    }));
  it('sem mudança no cadastro, não avisa', () =>
    withRepository(phases(), (repository) => {
      const { code, output } = repository.loop();
      assert.equal(code, 0, output);
      assert.doesNotMatch(output, /mudaram durante a sessão/);
    }));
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
