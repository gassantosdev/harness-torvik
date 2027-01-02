import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import { openDatabase } from '../core/database.mjs';
import { returnText } from '../core/frame.mjs';
import { readSession } from '../core/providers/claude.mjs';
import { phases } from './loop-support.mjs';
import { CONFIG, createRepository, ROOT, withRepository } from './support.mjs';

const HOUR = 3600;
const read = (name) => readSession(readFileSync(path.join(ROOT, 'tests/fixtures', `${name}.jsonl`), 'utf8'));
const lines = (...events) => events.map((event) => JSON.stringify(event)).join('\n');
const withQuota = (onQuota) => ({ ...phases(), 'torvik.config.json': JSON.stringify({ ...CONFIG, onQuota }) });
const rows = (repository, sql) => {
  const db = openDatabase(repository.database);
  try {
    return db.prepare(sql).all().map((row) => Object.values(row));
  } finally {
    db.close();
  }
};

describe('falta de cota nos dados do Claude Code', () => {
  for (const [name, until] of [['quota-2026-12-25', 1798172400000], ['quota-2026-12-29', 1798599600000]])
    it(`registro real: ${name}`, () => {
      const session = read(name);
      assert.deepEqual([session.isQuota, session.isWeekly, session.until], [true, false, until]);
    });

  it('erro 429 sem a janela também é falta de cota, sem hora para voltar', () => {
    const session = readSession(lines({ type: 'result', is_error: true, api_error_status: 429, result: 'x' }));
    assert.deepEqual([session.isQuota, session.until], [true, null]);
  });
  it('outro erro não é, mesmo que o texto fale em limite', () => {
    for (const status of [401, 500, 529, null]) {
      const result = { type: 'result', is_error: true, api_error_status: status, result: "You've hit your 5-hour limit" };
      assert.equal(readSession(lines(result)).isQuota, false);
    }
  });
  it('sessão que terminou bem não é, mesmo que o agente cite os eventos', () => {
    const quote = { type: 'assistant', message: { content: [{ type: 'text', text: '{"type":"rate_limit_event"}' }] } };
    assert.equal(readSession(lines(quote, { type: 'result', is_error: false, result: 'ok' })).isQuota, false);
  });
  it('com duas janelas esgotadas, vale a que volta por último', () => {
    const unifiedWindows = {
      five_hour: { status: 'rejected', resetsAt: 100 },
      seven_day_opus: { status: 'rejected', resetsAt: 900 },
    };
    const session = readSession(lines({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', unifiedWindows } }));
    assert.deepEqual([session.isWeekly, session.until], [true, 900_000]);
  });
});

describe('espera pela cota', () => {
  it('se a chamada mínima passa, a etapa segue sem espera', () =>
    withRepository(phases(), (repository) => {
      const { code, output } = repository.loop({ FAKE_MODE: 'limit', FAKE_RESET: String(4 * HOUR) });
      assert.equal(code, 0, output);
      assert.match(output, /A cota já está disponível/);
      assert.doesNotMatch(output, /Sem cota/);
      assert.equal(repository.probes().length, 1);
      assert.match(repository.probes()[0], /--model sonnet /);
    }));

  it('na implementação: espera, continua com os arquivos e não conta tentativa', () =>
    withRepository(phases(), (repository) => {
      const { code, output } = repository.loop({ FAKE_MODE: 'limit', FAKE_NO_QUOTA: '2', RALPH_MAX_ATTEMPTS: '1' });
      assert.equal(code, 0, output);
      assert.match(output, /Sem cota\. Nova tentativa às \d\d:\d\d[\s\S]*A cota voltou[\s\S]*continuando a etapa interrompida/);
      assert.match(repository.agentArgs()[1], /cortada por falta de cota/);
      assert.match(repository.git('ls-tree', '--name-only', 'HEAD'), /^novo\.txt$/m);
      assert.deepEqual(rows(repository, 'SELECT number, status FROM attempts'), [[1, 'approved']]);
      assert.deepEqual(rows(repository, "SELECT name, status FROM steps WHERE kind <> 'check' ORDER BY id"), [
        ['implement', 'stopped'],
        ['implement', 'pass'],
        ['review', 'pass'],
      ]);
      const run = path.join(repository.dir, repository.read('.ralph/current').trim());
      assert.ok(readdirSync(run).includes('fase-1-tentativa-1.sem-cota-1.jsonl'));
    }));

  it('na revisão: só ela roda de novo, e a chamada usa o modelo dela', () =>
    withRepository(phases(), (repository) => {
      const { code, output } = repository.loop({ FAKE_MODE: 'review-limit', FAKE_NO_QUOTA: '1' });
      assert.equal(code, 0, output);
      assert.deepEqual([repository.agentRuns(), repository.reviews()], [1, 2]);
      assert.match(repository.probes()[0], /--model opus /);
    }));

  it('cota que não volta termina em erro claro, e a próxima execução continua', () =>
    withRepository(phases(), (repository) => {
      const { code, output } = repository.loop({ FAKE_MODE: 'review-limit', FAKE_NO_QUOTA: '99', FAKE_RESET: '0' });
      assert.equal(code, 1);
      assert.match(output, /PAROU: a cota não voltou depois do horário, em 5 tentativas/);
      assert.equal(repository.probes().length, 6);
      assert.match(repository.loop().output, /Retomando a fase 1 pela revisão/);
      assert.equal(repository.agentRuns(), 1);
    }));

  it('limite semanal: não espera, avisa a data e continua depois', () =>
    withRepository(phases(), (repository) => {
      const env = { FAKE_MODE: 'review-limit', FAKE_NO_QUOTA: '9', FAKE_WINDOW: 'seven_day', FAKE_RESET: String(48 * HOUR) };
      const { code, output } = repository.loop(env);
      assert.equal(code, 1);
      assert.match(output, /PAROU: limite semanal atingido\. A cota volta em \d\d\/\d\d às \d\d:\d\d/);
      assert.equal(repository.probes().length, 1);
      assert.match(repository.loop().output, /Retomando a fase 1 pela revisão/);
    }));

  it('renovação além da espera máxima: para na hora', () =>
    withRepository(withQuota({ maxWait: '1h' }), (repository) => {
      const { code, output } = repository.loop({ FAKE_MODE: 'limit', FAKE_NO_QUOTA: '9', FAKE_RESET: String(2 * HOUR) });
      assert.equal(code, 1);
      assert.match(output, /além da espera máxima de 1h \(onQuota\.maxWait\)/);
    }));

  it('a volta em outro dia leva a data', () => {
    const at = (day, hour) => new Date(2027, 0, day, hour, 13).getTime();
    assert.equal(returnText(at(1, 23), at(1, 22)), 'às 23:13');
    assert.equal(returnText(at(2, 0), at(1, 23)), 'em 02/01 às 00:13');
  });
  it('o painel e o ps mostram a espera, e o stop funciona durante ela', async () => {
    const repository = createRepository(phases());
    try {
      const env = { FAKE_MODE: 'limit', FAKE_NO_QUOTA: '9', FAKE_RESET: String(HOUR) };
      assert.equal(repository.vik(['run', '.harness/phases.md'], env).code, 0);
      for (let i = 0; i < 150 && !repository.vik(['ps']).output.includes('esperando cota'); i += 1) await sleep(100);
      assert.match(repository.vik(['ps']).output, /esperando cota/);
      assert.match(repository.panel(), /⏳ Sem cota\. Continua (em \d\d\/\d\d )?às \d\d:\d\d \(faltam (01:00|00:59):\d\d\)/);
      const { code, output } = repository.vik(['stop']);
      assert.equal(code, 0, output);
      assert.match(repository.vik(['watch']).output, /parado pelo usuário/);
      assert.match(repository.loop().output, /Retomando a fase 1 pela implementação/);
    } finally {
      repository.vik(['stop']);
      repository.remove();
    }
  });
});

describe('perto do limite', () => {
  const run = (reset, check) =>
    withRepository(phases(), (repository) => {
      const { code, output } = repository.loop({ FAKE_MODE: 'near-limit', FAKE_RESET: String(reset) });
      assert.equal(code, 0, output);
      check(output, repository);
    });

  it('com a renovação próxima, espera antes da próxima etapa', () =>
    run(15, (output, repository) => {
      assert.match(output, /Cota em 96%, com renovação às \d\d:\d\d: esperando antes da próxima etapa/);
      assert.equal(repository.probes().length, 0);
    }));
  it('com a renovação longe, segue', () => run(2 * HOUR, (output) => assert.doesNotMatch(output, /esperando antes/)));
});
