// `tvk init` and `tvk config` refuse during a run, which their changes would stop.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { openDatabase } from '../core/database.mjs';
import { startOf } from '../core/runs.mjs';
import { phases } from './loop-support.mjs';
import { until } from './menu-support.mjs';
import { createRepository, ROOT } from './support.mjs';

const CONFIG_FILE = 'torvik.config.json';
const DOC = '.harness/phases.md';
const LOCKED = /Há uma execução neste projeto.*`tvk stop`/;
const NAME = '1';

async function withProject(check) {
  const repository = createRepository(phases());
  const children = [];
  /** `tvk` left open, waiting for an answer. */
  const open = async (args, question) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'bin/torvik.mjs'), ...args], { cwd: repository.dir, env: repository.env() });
    children.push(child);
    const opened = { output: '', code: null, answer: (...lines) => child.stdin.write(lines.map((line) => `${line}\n`).join('')) };
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (data) => (opened.output += data));
    child.on('close', (code) => (opened.code = code));
    await until(() => opened.output.includes(question), `"${question}"`);
    return opened;
  };
  try {
    await check(repository, open);
  } finally {
    for (const child of children) child.kill('SIGKILL');
    endRuns(repository);
    repository.vik(['stop']);
    repository.remove();
  }
}

/** A run of this process, which is alive, unless told otherwise. */
function addRun(repository, { root = repository.dir, pidStart = startOf(process.pid), endedAt = null } = {}) {
  const db = openDatabase(repository.database);
  try {
    db.prepare('INSERT INTO projects (id, name, root) VALUES (?, ?, ?)').run(root, 'loja', root);
    db.prepare("INSERT INTO runs (project_id, document, pid, pid_start, status, started_at, ended_at) VALUES (?, ?, ?, ?, 'running', ?, ?)").run(
      ...[root, DOC, process.pid, pidStart, Date.now(), endedAt],
    );
  } finally {
    db.close();
  }
}

/** Before `tvk stop`, which would signal this process and wait for its end. */
function endRuns(repository) {
  const db = openDatabase(repository.database);
  try {
    db.prepare('UPDATE runs SET ended_at = ? WHERE pid = ? AND ended_at IS NULL').run(Date.now(), process.pid);
  } finally {
    db.close();
  }
}

const opens = (repository) => assert.equal(repository.vikWith(['config'], ['']).code, 0);

describe('tvk init e tvk config durante uma execução', () => {
  it('recusam antes de perguntar, também com ela pausada, e voltam depois do tvk stop', () =>
    withProject(async (repository) => {
      const before = repository.read(CONFIG_FILE);
      const started = repository.vik(['run', DOC], { FAKE_MODE: 'slow' });
      assert.equal(started.code, 0, started.output);
      const refuses = () => {
        for (const args of [['init'], ['init', '--full'], ['config']]) {
          const { code, output } = repository.vikWith(args, [NAME, 'Outro nome', '']);
          assert.equal(code, 1, output);
          assert.match(output, LOCKED);
          assert.equal(output.trim().split('\n').length, 1, output);
        }
      };
      refuses();
      assert.equal(repository.vik(['pause']).code, 0);
      refuses();
      for (const args of [['notify'], ['status'], ['doctor']]) assert.doesNotMatch(repository.vikWith(args, ['1']).output, LOCKED);
      // `tvk watch` itself would follow the run until its end.
      assert.doesNotMatch(repository.panel(), LOCKED);
      assert.equal(repository.read(CONFIG_FILE), before);

      assert.equal(repository.vik(['stop']).code, 0);
      opens(repository);
    }));

  it('execução terminada, de processo morto ou de outro projeto não bloqueia', async () => {
    for (const run of [{ endedAt: Date.now() }, { pidStart: 'outro processo' }, { root: '/outro' }])
      await withProject((repository) => {
        addRun(repository, run);
        opens(repository);
      });
  });

  it('a execução começa com o tvk config aberto: a resposta não é gravada', () =>
    withProject(async (repository, open) => {
      const before = repository.read(CONFIG_FILE);
      const config = await open(['config'], 'Número do que alterar');
      addRun(repository);
      config.answer(NAME, 'Outro nome');
      await until(() => config.code !== null, 'o tvk config terminar');
      assert.equal(config.code, 1, config.output);
      assert.match(config.output, LOCKED);
      assert.match(config.output, /Esta alteração não foi gravada/);
      assert.equal(repository.read(CONFIG_FILE), before);
    }));

  it('o mesmo vale para o webhook', () =>
    withProject(async (repository, open) => {
      const config = await open(['config'], 'Número do que alterar');
      addRun(repository);
      config.answer(config.output.match(/(\d+)\) Webhook/)[1], 'https://n8n.exemplo.com/webhook', 'chave-falsa');
      await until(() => config.code !== null, 'o tvk config terminar');
      assert.match(config.output, /Esta alteração não foi gravada/);
      assert.ok(!existsSync(path.join(repository.dir, '../config/torvik/.env')));
    }));

  it('a execução começa com o tvk init aberto: nada é gravado', () =>
    withProject(async (repository, open) => {
      rmSync(path.join(repository.dir, CONFIG_FILE));
      const init = await open(['init'], 'Ctrl+C cancela');
      addRun(repository);
      // Name, architecture, personal data and the confirmation.
      init.answer('', '', 'n', '');
      await until(() => init.code !== null, 'o tvk init terminar');
      assert.equal(init.code, 1, init.output);
      assert.match(init.output, /Esta alteração não foi gravada/);
      assert.ok(!existsSync(path.join(repository.dir, CONFIG_FILE)));
    }));
});
