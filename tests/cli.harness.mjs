import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import { documentedCommands, handledCommands } from '../core/cli.mjs';
import { helpTable, helpText } from '../core/commands.mjs';
import { phases } from './loop-support.mjs';
import { CONFIG, createRepository, ROOT } from './support.mjs';

const VIK = path.join(ROOT, 'bin/torvik.mjs');
const DOC = '.harness/phases.md';
const hasScript = spawnSync('script', ['--version']).status === 0;

async function until(condition, what) {
  for (let i = 0; i < 150; i += 1) {
    if (await condition()) return;
    await sleep(100);
  }
  assert.fail(`não aconteceu: ${what}`);
}

/** A repository whose execution, if left behind, is stopped at the end. */
async function withProject(files, check) {
  const repository = createRepository({ ...phases(), ...files });
  try {
    await check(repository);
  } finally {
    repository.vik(['stop']);
    repository.remove();
  }
}
const isIdle = (repository) => repository.vik(['ps']).output.includes('Nenhuma execução');
const start = (repository, env = {}) => {
  const { code, output } = repository.vik(['run', DOC], { FAKE_MODE: 'slow', ...env });
  assert.equal(code, 0, output);
  assert.ok(output.includes('segundo plano'), output);
};
const implementing = (repository) =>
  until(() => /implementando/.test(repository.vik(['ps']).output), 'a fase começar');

describe('comandos', () => {
  it('a lista, o código e o README dizem o mesmo', () => {
    assert.deepEqual(documentedCommands().sort(), handledCommands().sort());
    assert.ok(readFileSync(path.join(ROOT, 'README.md'), 'utf8').includes(helpTable()));
  });
  it('comando errado mostra a lista', () => {
    const { status, stderr } = spawnSync('node', [VIK, 'wtach'], { encoding: 'utf8' });
    assert.equal(status, 1);
    assert.ok(stderr.includes('Comando desconhecido: wtach') && stderr.includes(helpText()), stderr);
  });
  it('fora de um repositório, recusa; watch lista as execuções', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'harness-out-'));
    try {
      const env = { ...process.env, XDG_DATA_HOME: dir };
      const vik = (...args) => spawnSync('node', [VIK, ...args], { cwd: dir, encoding: 'utf8', env });
      for (const args of [[], ['run'], ['status'], ['stop']]) {
        const { status, stderr } = vik(...args);
        assert.equal(status, 1);
        assert.match(stderr, /não é de um repositório Git/);
      }
      const { status, stdout } = vik('watch');
      assert.equal(status, 0);
      assert.match(stdout, /Nenhuma execução em andamento/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('o menu abre com a lista', () =>
    withProject({}, (repository) => {
      assert.ok(repository.vik([]).output.includes(helpText()));
    }));
  it('erro na configuração e arquivo ausente aparecem na hora', () =>
    withProject({ 'torvik.config.json': JSON.stringify({ ...CONFIG, preset: 'django' }) }, (repository) => {
      assert.match(repository.vik(['run', DOC]).output, /preset: use nestjs, nextjs, vite ou other/);
      repository.write('torvik.config.json', JSON.stringify(CONFIG));
      assert.match(repository.vik(['run', 'nada.md']).output, /Arquivo não encontrado: nada\.md/);
    }));
});

describe('execução em segundo plano', () => {
  it('começa de uma subpasta, aparece no ps, recusa a segunda e entrega', () =>
    withProject({ 'src/deep/a.txt': '' }, async (repository) => {
      const { code, output } = repository.vik(['run', '../../.harness/phases.md'], { FAKE_MODE: 'slow' }, 'src/deep');
      assert.equal(code, 0, output);
      await implementing(repository);
      assert.match(
        repository.vik(['ps']).output,
        /PROJETO +FUNCIONALIDADE +FASE +SITUAÇÃO +PASTA +TOTAL\nRepository +Phases +fase 1 de 1 +implementando +\S+\/repository +0%/,
      );
      const second = repository.vik(['run', DOC]);
      assert.equal(second.code, 1);
      assert.match(second.output, /Já há uma execução neste projeto/);

      repository.write('.ralph/go', '');
      await until(() => isIdle(repository), 'a execução terminar');
      assert.equal(repository.commits(), 1);
      const watch = repository.vik(['watch'], {}, 'src');
      assert.equal(watch.code, 0, watch.output);
      assert.match(watch.output, /✅ Concluído/);
    }));

  it('stop encerra a execução e o agente, e outra pode começar', () =>
    withProject({}, async (repository) => {
      start(repository);
      await implementing(repository);
      const { code, output } = repository.vik(['stop']);
      assert.equal(code, 0, output);
      assert.ok(isIdle(repository));
      const watch = repository.vik(['watch']);
      assert.equal(watch.code, 1);
      assert.match(watch.output, /parado pelo usuário/);
      assert.match(repository.vik(['stop']).output, /Não há execução neste projeto/);
      const agents = spawnSync('pgrep', ['-f', `Documento de fases: ${DOC}`], { cwd: repository.dir, encoding: 'utf8' });
      const here = agents.stdout.split('\n').filter(Boolean).filter((pid) => {
        try {
          return readFileSync(`/proc/${pid}/environ`, 'utf8').includes(repository.dir);
        } catch {
          return false;
        }
      });
      assert.deepEqual(here, []);
      start(repository);
    }));

  it('pause espera a próxima etapa, e resume continua', () =>
    withProject({}, async (repository) => {
      start(repository);
      await implementing(repository);
      assert.equal(repository.vik(['pause']).code, 0);
      repository.write('.ralph/go', '');
      await until(() => /pausado/.test(repository.vik(['ps']).output), 'pausar');
      assert.equal(repository.commits(), 0);
      assert.equal(repository.vik(['resume']).code, 0);
      await until(() => isIdle(repository), 'terminar');
      assert.equal(repository.commits(), 1);
    }));

  it('se para antes da primeira fase, o watch mostra o motivo, não a execução anterior', () =>
    withProject({}, async (repository) => {
      repository.loop();
      repository.write('solto.txt', '');
      await sleep(1100);
      start(repository, { FAKE_MODE: 'pass' });
      await until(() => isIdle(repository), 'parar');
      const { code, output } = repository.vik(['watch']);
      assert.equal(code, 1);
      assert.match(output, /parou antes da primeira fase[\s\S]*há mudanças não commitadas/);
    }));

  it('processo morto aparece como interrompido', () =>
    withProject({}, async (repository) => {
      start(repository);
      await implementing(repository);
      const [run] = repository.read('.ralph/current').trim().split('-').slice(-1);
      process.kill(Number(run), 'SIGKILL');
      await until(() => isIdle(repository), 'perceber que morreu');
      const { code, output } = repository.vik(['watch']);
      repository.write('.ralph/go', '');
      assert.equal(code, 1);
      assert.match(output, /A execução foi interrompida/);
    }));
});

describe('teclas do painel', { skip: !hasScript && 'sem o comando script' }, () => {
  /** The panel in a real terminal. */
  function openPanel(repository) {
    const child = spawn('script', ['-qec', `"${process.execPath}" "${VIK}" watch`, '/dev/null'], {
      cwd: repository.dir,
      env: { ...repository.env(), TERM: 'xterm' },
    });
    const panel = { output: '', code: null, press: (key) => child.stdin.write(key) };
    child.stdout.on('data', (data) => (panel.output += data));
    child.on('exit', (code) => (panel.code = code));
    return panel;
  }

  it('q fecha só o painel; p pausa; s pede confirmação e para', () =>
    withProject({}, async (repository) => {
      const pauseFile = path.join(repository.dir, '.ralph/pause');
      start(repository);
      await implementing(repository);

      const first = openPanel(repository);
      await until(() => first.output.includes('[q] fechar o painel'), 'o painel abrir');
      first.press('p');
      await until(() => existsSync(pauseFile), 'pausar');
      first.press('p');
      await until(() => !existsSync(pauseFile), 'continuar');
      first.press('q');
      await until(() => first.code !== null, 'o painel fechar');
      assert.equal(first.code, 0);
      assert.match(first.output, /A execução continua/);
      assert.ok(!isIdle(repository));

      const second = openPanel(repository);
      await until(() => second.output.includes('[s] parar'), 'o painel reabrir');
      second.press('s');
      await until(() => second.output.includes('Parar a execução?'), 'a confirmação');
      second.press('n');
      await sleep(300);
      assert.ok(!isIdle(repository));
      second.press('s');
      await sleep(300);
      second.press('s');
      await until(() => second.code !== null, 'a execução parar');
      assert.ok(isIdle(repository));
      assert.match(second.output, /parado pelo usuário/);
    }));
});
