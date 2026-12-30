// Options that came from the sindico-ia harness: each one works when it is
// configured and does nothing when it is absent.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { findRemote } from '../core/local-env.mjs';
import { check, DONE, phases, stopped } from './loop-support.mjs';
import { CONFIG, runHook, withRepository } from './support.mjs';

const LOG = '.ralph/order.log';
const withConfig = (changes, files = {}) => ({
  ...phases(),
  ...files,
  'torvik.config.json': JSON.stringify({ ...CONFIG, ...changes }),
});

describe('checks com paths', () => {
  const web = (when) => ({ name: 'web', run: `echo web >>${LOG}`, paths: ['web'], ...(when && { when }) });
  const ran = (repository) => {
    try {
      return repository.read(LOG).trim().split('\n').length;
    } catch {
      return 0;
    }
  };

  for (const [mode, when, expected] of [
    ['web', undefined, 1],
    ['pass', undefined, 0],
    ['web', 'last-phase', 1],
    ['pass', 'last-phase', 0],
  ])
    it(`${expected ? 'roda' : 'não roda'}: ${mode === 'web' ? 'com' : 'sem'} mudança, ${when ?? 'toda fase'}`, () =>
      check(mode, { ...DONE, also: (repository) => assert.equal(ran(repository), expected) },
        withConfig({ checks: [web(when)] })));
  it('na retomada, a de last-phase olha a branch inteira', () =>
    withRepository(withConfig({ checks: [web('last-phase')] }), (repository) => {
      repository.loop({ FAKE_MODE: 'web' });
      repository.loop();
      assert.equal(ran(repository), 2);
    }));
  it('o hook do fim da sessão respeita o paths', () =>
    withRepository({}, (repository) => {
      const CLAUDE_PROJECT_DIR = repository.git('rev-parse', '--show-toplevel').trim();
      const RALPH_CHECKS = JSON.stringify([{ run: 'false', paths: ['web'] }]);
      const stop = () => runHook('stop.mjs', {}, { CLAUDE_PROJECT_DIR, RALPH_CHECKS }).status;
      repository.write('src/a.ts', '');
      assert.equal(stop(), 0);
      repository.write('web/a.ts', '');
      assert.equal(stop(), 2);
    }));
});

describe('localEnv', () => {
  const problemsOf = (files, env = {}) => {
    const dir = mkdtempSync(path.join(tmpdir(), 'harness-env-'));
    try {
      for (const [file, text] of Object.entries(files)) writeFileSync(path.join(dir, file), text);
      return findRemote(['DATABASE_URL'], dir, env);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const LOCAL = 'postgresql://u:p@localhost:5432/db';
  const REMOTE = 'postgresql://u:falsa@banco.example/db';

  for (const [name, files, env] of [
    ['endereço local', { '.env': `DATABASE_URL="${LOCAL}" # local\n` }],
    ['só no ambiente', {}, { DATABASE_URL: 'postgres://127.0.0.1/db' }],
    ['exemplo e produção não contam', { '.env': `DATABASE_URL=${LOCAL}`, '.env.example': `DATABASE_URL=${REMOTE}`, '.env.production': `DATABASE_URL=${REMOTE}` }],
  ])
    it(`aceita: ${name}`, () => assert.deepEqual(problemsOf(files, env), []));
  for (const [name, files, env] of [
    ['remoto', { '.env': `DATABASE_URL=${REMOTE}` }],
    ['remoto só no .env.local', { '.env': `DATABASE_URL=${LOCAL}`, '.env.local': `export DATABASE_URL='${REMOTE}'` }],
    ['remoto só no ambiente', { '.env': `DATABASE_URL=${LOCAL}` }, { DATABASE_URL: REMOTE }],
    ['host trocado por parâmetro', { '.env': `DATABASE_URL=${LOCAL}?host=banco.example` }],
    ['nome parecido com localhost', { '.env': 'DATABASE_URL=postgres://localhost.example/db' }],
    ['ausente', { '.env': 'OUTRA=1' }],
  ])
    it(`recusa sem mostrar o valor: ${name}`, () => {
      const problems = problemsOf(files, env);
      assert.equal(problems.length, 1);
      assert.doesNotMatch(problems[0], /falsa|example/);
    });

  it('para o loop antes do setup', () =>
    withRepository(
      withConfig({ protect: { localEnv: ['DATABASE_URL'] }, setup: [`echo x >>${LOG}`] }),
      (repository) => {
        const { code, output } = repository.loop({ DATABASE_URL: REMOTE });
        assert.equal(code, 1);
        assert.ok(output.includes('DATABASE_URL não aponta para esta máquina'), output);
        assert.ok(!output.includes('falsa'), output);
        assert.throws(() => repository.read(LOG));
        assert.equal(repository.agentRuns(), 0);
      },
    ));
});

describe('evals', () => {
  const allowedFor = (line) => {
    let allowed;
    const document = `${phases()['.harness/phases.md']}\n${line}\n`;
    withRepository({ '.harness/phases.md': document }, (repository) => {
      const { code, output } = repository.loop();
      assert.equal(code, 0, output);
      allowed = repository.agentArgs().filter((arg) => arg.startsWith('Bash('));
    });
    return allowed;
  };
  it('a fase libera só os que aprova', () => {
    assert.deepEqual(allowedFor('Evals aprovados: `npm run eval:triagem -- --limit=5`, `rm -rf x`.'), [
      'Bash(npm run eval:triagem -- --limit=5:*)',
    ]);
    assert.deepEqual(allowedFor(''), []);
  });

  const files = { 'evals/cases.json': '[]\n' };
  const protect = { appendOnly: ['evals'] };
  it('caso existente alterado para', () =>
    check('eval-case', stopped('protect.appendOnly foi alterado'), withConfig({ protect }, files)));
  it('caso novo passa', () => check('new-eval-case', DONE, withConfig({ protect }, files)));
  it('sem appendOnly, a alteração passa', () => check('eval-case', DONE, withConfig({}, files)));
  it('o hook avisa na hora, e as migrations funcionam igual', () =>
    withRepository({ ...files, 'prisma/migrations/1/migration.sql': '' }, (repository) => {
      const CLAUDE_PROJECT_DIR = repository.git('rev-parse', '--show-toplevel').trim();
      const env = { CLAUDE_PROJECT_DIR, RALPH_LOOP: '1', RALPH_PROTECT: JSON.stringify(protect) };
      const edit = (file_path) =>
        runHook('pre-tool-use.mjs', { tool_name: 'Edit', tool_input: { file_path } }, env).status;
      assert.deepEqual(
        ['evals/cases.json', 'prisma/migrations/1/migration.sql', 'evals/new.json', 'prisma/migrations/2/migration.sql'].map(edit),
        [2, 2, 0, 0],
      );
    }));
});

describe('mais de um package.json', () => {
  const files = { 'web/package.json': '{"dependencies":{"react":"^19"}}' };
  it('lib nova sem aprovação para', () =>
    check('web-lib', stopped('lodash@^4 fora da lista aprovada (web/package.json)'), { ...phases(), ...files }));
  it('aprovada passa e aparece na descrição', () =>
    check(
      'web-lib',
      {
        ...DONE,
        also: ({ git }) =>
          assert.match(git('config', 'branch.feat/phases.description'), /lib nova ou atualizada: web\/package\.json lodash \^4/),
      },
      { ...phases('`lodash`.'), ...files },
    ));
});
