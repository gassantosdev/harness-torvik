import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { openDatabase, readMigrations } from '../core/database.mjs';
import { phases } from './loop-support.mjs';
import { CONFIG, ROADMAP, ROOT, withRepository } from './support.mjs';

const MIGRATIONS = readMigrations();
const core = (file) => JSON.stringify(path.join(ROOT, 'core', file));

async function withFolder(check) {
  const dir = mkdtempSync(path.join(tmpdir(), 'harness-db-'));
  try {
    await check(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Opens, reads and closes, so that the folder can be removed. */
function read(file, sql, migrations) {
  const db = openDatabase(file, migrations);
  try {
    return db.prepare(sql).all().map((row) => ({ ...row }));
  } finally {
    db.close();
  }
}
const schemaOf = (file, migrations) => read(file, 'SELECT type, name, sql FROM sqlite_schema ORDER BY name', migrations);

/** Runs the code in its own process, with the database inside `dir`. */
function runNode(code, dir, args = []) {
  const child = spawn(process.execPath, ['--input-type=module', '-e', code, ...args], {
    cwd: dir,
    env: { ...process.env, XDG_DATA_HOME: dir },
  });
  let output = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (data) => (output += data));
  return new Promise((resolve) => child.on('close', (code) => resolve({ code, output })));
}

describe('banco', () => {
  it('novo e de cada versão anterior chegam ao mesmo esquema, sem perder dados', () =>
    withFolder((dir) => {
      const next = [...MIGRATIONS, "ALTER TABLE projects ADD COLUMN extra TEXT NOT NULL DEFAULT 'x'"];
      const expected = schemaOf(path.join(dir, 'new.db'), next);
      for (let version = 1; version < next.length; version += 1) {
        const file = path.join(dir, `from-${version}.db`);
        const db = openDatabase(file, next.slice(0, version));
        db.exec("INSERT INTO projects (id, name, root) VALUES ('a', 'loja', '/loja')");
        db.close();
        assert.deepEqual(schemaOf(file, next), expected);
        assert.deepEqual(read(file, 'SELECT id, extra FROM projects', next), [{ id: 'a', extra: 'x' }]);
      }
    }));

  it('migração com erro não deixa nada pela metade', () =>
    withFolder((dir) => {
      const file = path.join(dir, 'a.db');
      assert.throws(() => openDatabase(file, [...MIGRATIONS, 'CREATE TABLE half (id INTEGER); SELECT nada;']));
      assert.deepEqual(read(file, "SELECT name FROM sqlite_schema WHERE name IN ('half', 'projects')"), [{ name: 'projects' }]);
    }));

  it('recusa um banco de uma versão mais nova', () =>
    withFolder((dir) => {
      const file = path.join(dir, 'a.db');
      openDatabase(file, [...MIGRATIONS, 'CREATE TABLE later (id INTEGER)']).close();
      assert.throws(() => openDatabase(file), /versão mais nova do Torvik/);
    }));

  it('só o usuário tem acesso', () =>
    withFolder((dir) => {
      const file = path.join(dir, 'torvik/torvik.db');
      openDatabase(file).close();
      assert.equal(statSync(file).mode & 0o777, 0o600);
      assert.equal(statSync(path.dirname(file)).mode & 0o777, 0o700);
    }));

  it('quatro processos criam o banco e gravam ao mesmo tempo, sem perder nada', () =>
    withFolder(async (dir) => {
      const code = `
        import { database, transaction } from ${core('database.mjs')};
        const [name] = process.argv.slice(1);
        const db = database();
        for (let i = 0; i < 200; i += 1)
          transaction(db, () => db.prepare('INSERT INTO projects (id, name, root) VALUES (?, ?, ?)').run(name + i, name, '/'));`;
      const results = await Promise.all(['a', 'b', 'c', 'd'].map((name) => runNode(code, dir, [name])));
      for (const { code, output } of results) assert.equal(code, 0, output);
      assert.deepEqual(read(path.join(dir, 'torvik/torvik.db'), 'SELECT count(*) AS total FROM projects'), [{ total: 800 }]);
    }));

  it('o comando recusa um Node antigo com a versão necessária', () =>
    withFolder((dir) => {
      const preload = path.join(dir, 'old.cjs');
      writeFileSync(preload, "Object.defineProperty(process.versions, 'node', { value: '20.11.0' });");
      const { status, stderr } = spawnSync('node', ['--require', preload, path.join(ROOT, 'bin/torvik.mjs'), 'help'], { encoding: 'utf8' });
      assert.equal(status, 1);
      assert.match(stderr, /precisa do Node 22\.19 ou mais novo\. Este é o 20\.11\.0/);
    }));
});

describe('uma execução por projeto', () => {
  const config = (projectId) => JSON.stringify({ ...CONFIG, projectId });
  const claim = `
    import { claimRun } from ${core('runs.mjs')};
    const [pid] = process.argv.slice(1);
    try {
      claimRun(process.cwd(), 'fases.md', Number(pid) || process.pid);
      console.log('começou');
      await new Promise((resolve) => setTimeout(resolve, 1500));
    } catch (error) { console.log(error.message); }`;

  it('quatro começam juntas e só uma é aceita', () =>
    withFolder(async (dir) => {
      writeFileSync(path.join(dir, 'torvik.config.json'), config('a'));
      const outputs = (await Promise.all([1, 2, 3, 4].map(() => runNode(claim, dir)))).map(({ output }) => output);
      assert.equal(outputs.filter((output) => output === 'começou\n').length, 1, outputs.join());
      assert.equal(outputs.filter((output) => output.includes('Já há uma execução neste projeto')).length, 3, outputs.join());
    }));

  it('a trava de um processo morto é liberada, e a execução fica como interrompida', () =>
    withFolder(async (dir) => {
      writeFileSync(path.join(dir, 'torvik.config.json'), config('a'));
      const dead = String(spawnSync('true').pid);
      assert.equal((await runNode(claim, dir, [dead])).output, 'começou\n');
      assert.equal((await runNode(claim, dir)).output, 'começou\n');
      assert.deepEqual(read(path.join(dir, 'torvik/torvik.db'), 'SELECT status FROM runs ORDER BY id'), [
        { status: 'interrupted' },
        { status: 'running' },
      ]);
    }));

  it('o projeto continua o mesmo se a pasta muda de lugar, e duas pastas não dividem o ID', () =>
    withRepository(phases(), (repository) => {
      const moved = `${repository.dir}-novo`;
      const run = (cwd) =>
        spawnSync('bash', [path.join(ROOT, 'core/loop.sh'), '.harness/phases.md'], { cwd, encoding: 'utf8', env: repository.env() });
      assert.equal(run(repository.dir).status, 0);
      spawnSync('cp', ['-r', repository.dir, moved]);
      assert.match(run(moved).stderr, /projectId "teste" já é usado em \S+\/repository\./);
      renameSync(repository.dir, `${repository.dir}-antigo`);
      rmSync(path.join(`${repository.dir}-antigo`, 'torvik.config.json'));
      assert.equal(run(moved).status, 0);
      assert.deepEqual(read(repository.database, 'SELECT root FROM projects'), [{ root: moved }]);
      assert.deepEqual(read(repository.database, 'SELECT count(*) AS total FROM runs'), [{ total: 2 }]);
    }));
});

describe('histórico', () => {
  const query = (repository, sql) => read(repository.database, sql);

  it('guarda uma execução com reprovações e aprovação', () =>
    withRepository(phases(), (repository) => {
      const { code, output } = repository.loop({ FAKE_MODE: 'third-time' });
      assert.equal(code, 0, output);
      assert.doesNotMatch(output, /aviso: o banco/);
      assert.deepEqual(query(repository, 'SELECT status, message, document FROM runs'), [
        { status: 'success', message: 'Concluído: 1 fases.', document: '.harness/phases.md' },
      ]);
      assert.deepEqual(query(repository, 'SELECT name, status FROM features'), [{ name: 'phases', status: 'done' }]);
      assert.deepEqual(query(repository, 'SELECT number, title, status FROM phases'), [{ number: 1, title: 'exemplo', status: 'done' }]);
      assert.deepEqual(query(repository, 'SELECT code, title, status FROM tasks'), [{ code: '1.1', title: 'Exemplo', status: 'done' }]);
      assert.deepEqual(query(repository, 'SELECT number, status, reason FROM attempts ORDER BY number'), [
        { number: 1, status: 'rejected', reason: 'checagem: npm test falhou' },
        { number: 2, status: 'rejected', reason: 'revisor: Falta validar o valor' },
        { number: 3, status: 'approved', reason: null },
      ]);
      const steps = query(
        repository,
        `SELECT attempts.number || ' ' || steps.name || ' ' || steps.status AS step, cost_usd AS usd
         FROM steps JOIN attempts ON attempts.id = attempt_id ORDER BY steps.id`,
      );
      assert.deepEqual(
        steps.map(({ step, usd }) => (usd === null ? step : `${step} ${usd}`)),
        [
          ...['1 implement pass 0.5', '1 libs-sem-uso pass', '1 lint pass', '1 testes fail', '1 build pass'],
          ...['2 implement pass 0.5', '2 libs-sem-uso pass', '2 lint pass', '2 testes pass', '2 build pass', '2 review fail 0.25'],
          ...['3 implement pass 0.5', '3 libs-sem-uso pass', '3 lint pass', '3 testes pass', '3 build pass', '3 review pass 0.25'],
        ],
      );
      assert.deepEqual(query(repository, "SELECT session_id FROM steps WHERE session_id IS NOT NULL"), [{ session_id: 'sessao-revisao' }]);
      // The review quotes code: only its path is kept.
      const all = ['attempts', 'steps', 'tasks'].flatMap((table) => query(repository, `SELECT * FROM ${table}`));
      assert.ok(!JSON.stringify(all).includes('segredo'));
    }));

  it('sessão com erro: a tentativa fica parada, com o motivo, e nada continua aberto', () =>
    withRepository(phases(), (repository) => {
      assert.equal(repository.loop({ FAKE_MODE: 'quota' }).code, 1);
      const [attempt] = query(repository, 'SELECT status, reason FROM attempts');
      assert.equal(attempt.status, 'stopped');
      assert.match(attempt.reason, /usage limit reached/);
      assert.deepEqual(query(repository, 'SELECT status FROM steps'), [{ status: 'fail' }]);
      assert.deepEqual(query(repository, 'SELECT status FROM phases UNION ALL SELECT status FROM features'), [{ status: 'failed' }, { status: 'failed' }]);
      assert.deepEqual(query(repository, 'SELECT status, ended_at IS NOT NULL AS ended FROM runs'), [{ status: 'failure', ended: 1 }]);
    }));

  it('tarefa que o agente deu como pronta fica a confirmar até a aprovação', () =>
    withRepository(phases(), (repository) => {
      assert.equal(repository.loop({ FAKE_MODE: 'red', RALPH_MAX_ATTEMPTS: '1' }).code, 1);
      assert.deepEqual(query(repository, 'SELECT status FROM tasks'), [{ status: 'unconfirmed' }]);
    }));

  it('parada antes da primeira fase também encerra a execução', () =>
    withRepository(phases(), (repository) => {
      repository.write('solto.txt', '');
      assert.equal(repository.loop().code, 1);
      const [run] = query(repository, 'SELECT status, message FROM runs');
      assert.equal(run.status, 'failure');
      assert.match(run.message, /há mudanças não commitadas/);
    }));

  it('roadmap: uma execução, com a ordem, as dependências e a situação de cada funcionalidade', () => {
    const doc = '## Fase 1: exemplo\n\n| 1.1 Exemplo | teste |\n\nDependências aprovadas: nenhuma.\n';
    const row = (n, name, deps) => `| ${n} | ${name} | x | ${deps} | [f](fases-${name}.md) | pendente |`;
    const files = {
      [ROADMAP]: ['# Roadmap', '', '## Funcionalidades', '', '| # | Nome | O que | Depende | Fases | Status |', '|---|---|---|---|---|---|', row(1, 'login', '-'), row(2, 'perfil', '1'), row(3, 'busca', '-'), ''].join('\n'),
      ...Object.fromEntries(['login', 'perfil', 'busca'].map((name) => [`.harness/specs/fases-${name}.md`, doc])),
    };
    withRepository(files, (repository) => {
      const { code, output } = repository.roadmap({ FAKE_FAIL: '.harness/specs/fases-login.md' });
      assert.equal(code, 1, output);
      assert.doesNotMatch(output, /aviso: o banco/);
      assert.deepEqual(query(repository, 'SELECT position, name, depends_on, status FROM features ORDER BY position'), [
        { position: 1, name: 'login', depends_on: '[]', status: 'failed' },
        { position: 2, name: 'perfil', depends_on: '[1]', status: 'blocked' },
        { position: 3, name: 'busca', depends_on: '[]', status: 'done' },
      ]);
      assert.deepEqual(query(repository, 'SELECT status FROM runs'), [{ status: 'failure' }]);
    });
  });

  it('se o banco falha no meio, a fase é entregue e o log avisa', () =>
    withRepository(phases(), (repository) => {
      const { code, output } = repository.loop({ TORVIK_RUN_ID: '999' });
      assert.equal(code, 0, output);
      assert.equal(repository.commits(), 1);
      assert.match(output, /aviso: o banco não registrou esta etapa/);
    }));

  it('se o banco não abre no começo, nada é gasto', { skip: process.getuid?.() === 0 && 'root ignora permissões' }, () =>
    withRepository(phases(), (repository) => {
      const dir = path.dirname(path.dirname(repository.database));
      repository.write('../data/x', '');
      chmodSync(dir, 0o500);
      const { code, output } = repository.loop();
      chmodSync(dir, 0o700);
      assert.equal(code, 1);
      assert.match(output, /não consegui registrar a execução no banco/);
      assert.equal(repository.agentRuns(), 0);
    }));
});
