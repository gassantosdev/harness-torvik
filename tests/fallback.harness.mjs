// One agent goes on when the other stops.
import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, it } from 'node:test';

import { agentsOf, parseConfig } from '../core/config.mjs';
import { openDatabase } from '../core/database.mjs';
import { phases } from './loop-support.mjs';
import { CONFIG, ROOT, withRepository } from './support.mjs';

const HOUR = 3600;
const BOTH = { RALPH_AGENT_CMD: path.join(ROOT, 'tests/fake-agents.sh') };
const withFallback = { ...phases(), 'torvik.config.json': JSON.stringify({ ...CONFIG, fallback: true }) };

/** Who ran each session, in order, and how it ended. */
function sessionsOf(repository) {
  const db = openDatabase(repository.database);
  try {
    return db.prepare("SELECT provider, name, status FROM steps WHERE kind <> 'check' ORDER BY id").all().map((row) => Object.values(row).join(' '));
  } finally {
    db.close();
  }
}

/** Runs the loop until the end and compares the sessions. */
const delivers = (env, sessions, check = () => {}) =>
  withRepository(withFallback, (repository) => {
    const { code, output } = repository.loop({ ...BOTH, RALPH_MAX_ATTEMPTS: '1', ...env });
    assert.equal(code, 0, output);
    assert.deepEqual(sessionsOf(repository), sessions, output);
    check(repository, output);
  });

describe('agentes da execução', () => {
  const read = (changes, env = {}) => agentsOf(parseConfig(JSON.stringify({ ...CONFIG, ...changes })), env);

  it('sem fallback, só um; com ele, o preferido primeiro', () => {
    const ids = (...args) => read(...args).map(({ id }) => id);
    assert.deepEqual(ids({}), ['claude']);
    assert.deepEqual(ids({ fallback: true }), ['claude', 'agy']);
    assert.deepEqual(ids({ fallback: true }, { RALPH_PROVIDER: 'agy' }), ['agy', 'claude']);
    assert.deepEqual(ids({ fallback: true }, { RALPH_FALLBACK: '0' }), ['claude']);
  });
  it('o modelo do terminal é só do preferido', () => {
    const models = read({ fallback: true }, { RALPH_MODEL: 'opus', RALPH_EFFORT: 'max' }).map(({ env }) => `${env.RALPH_MODEL} ${env.RALPH_EFFORT}`);
    assert.deepEqual(models, ['opus max', 'gemini-4-neon medium']);
  });
  it('o reserva usa os modelos e esforços definidos em providers', () => {
    const providers = { agy: { implement: { model: 'gemini-4-carbon' }, review: { model: 'gemini-4-neon', effort: 'high' } } };
    const [, reserve] = read({ fallback: true, providers });
    assert.deepEqual(reserve.env, {
      RALPH_PROVIDER: 'agy',
      RALPH_MODEL: 'gemini-4-carbon',
      RALPH_REVIEW_MODEL: 'gemini-4-neon',
      RALPH_EFFORT: '',
      RALPH_REVIEW_EFFORT: 'high',
    });
  });
});

describe('troca automática', () => {
  it('Claude sem cota: o agy continua na hora, com os arquivos, e assina o PR', () =>
    delivers({ FAKE_MODE: 'limit', FAKE_RESET: String(4 * HOUR) }, ['claude implement stopped', 'agy implement pass', 'agy review pass'], (repository, output) => {
      assert.match(output, /Claude Code sem cota\. O outro agente continua/);
      assert.doesNotMatch(output, /Nova tentativa às/);
      assert.equal(repository.probes().length, 0);
      assert.match(repository.git('ls-tree', '--name-only', 'HEAD'), /^novo\.txt$/m);
      const description = repository.git('config', 'branch.feat/phases.description');
      assert.match(description, /Antigravity CLI/);
      assert.doesNotMatch(description, /Claude Code/);
    }));
  it('Claude com erro na revisão: o agy revisa', () =>
    delivers({ FAKE_MODE: 'review-quota' }, ['claude implement pass', 'claude review fail', 'agy review pass'], (_, output) =>
      assert.match(output, /Claude Code parou com erro: usage limit reached/),
    ));
  it('agy sem cota: o Claude continua', () =>
    delivers({ RALPH_PROVIDER: 'agy', FAKE_AGY: 'limit' }, ['agy implement stopped', 'claude implement pass', 'claude review pass']));
  it('o preferido volta quando a cota dele renova', () =>
    delivers({ FAKE_MODE: 'limit', FAKE_RESET: '1' }, ['claude implement stopped', 'agy implement pass', 'claude review pass']));
  it('os dois sem cota: espera o que volta primeiro', () =>
    delivers({ FAKE_MODE: 'limit', FAKE_RESET: '600', FAKE_AGY: 'limit' }, ['claude implement stopped', 'agy implement stopped', 'claude implement pass', 'claude review pass'], (_, output) =>
      assert.match(output, /A cota já está disponível/),
    ));
  it('sem fallback, o erro para a execução como antes', () =>
    withRepository(phases(), (repository) => {
      const { code, output } = repository.loop({ ...BOTH, FAKE_MODE: 'review-quota' });
      assert.equal(code, 1);
      assert.match(output, /o agente encerrou com erro \(API ou limite\): usage limit reached/);
    }));
});

describe('quem assume depois de uma falha', () => {
  const failed = (repository, provider, event) => {
    repository.write('.ralph/stream', JSON.stringify({ type: 'result', is_error: true, result: 'x', ...event }));
    return repository.node(['core/agent-choice.mjs', 'failed', '.ralph/stream', 'm', 'claude', 'agy'], { ...BOTH, RALPH_PROVIDER: provider }).output.trim();
  };
  const QUOTA = { api_error_status: 429 };

  it('o teto de custo não é contornado pelo outro agente', () =>
    withRepository({}, (repository) => assert.equal(failed(repository, 'claude', { subtype: 'error_max_budget_usd' }), 'stop')));
  it('os dois fora do ar: para', () =>
    withRepository({}, (repository) => {
      assert.equal(failed(repository, 'claude'), 'switch agy');
      assert.equal(failed(repository, 'agy'), 'stop');
    }));
  it('um fora do ar e o outro sem cota: espera a cota', () =>
    withRepository({}, (repository) => {
      assert.equal(failed(repository, 'claude', QUOTA), 'switch agy');
      assert.equal(failed(repository, 'agy'), 'wait claude');
    }));
});

describe('comando e doctor', () => {
  it('--fallback fica guardado para a nova tentativa', () =>
    withRepository(phases(), (repository) => {
      try {
        const { code, output } = repository.vik(['run', '--fallback', '.harness/phases.md'], BOTH);
        assert.equal(code, 0, output);
        assert.equal(JSON.parse(repository.read('.ralph/options.json')).env.RALPH_FALLBACK, '1');
      } finally {
        repository.vik(['stop']);
      }
    }));
  it('o doctor confere os dois agentes', () =>
    withRepository({ ...phases(), 'torvik.config.json': JSON.stringify({ ...CONFIG, fallback: true, limits: { maxCostUsd: 5 } }) }, (repository) => {
      const { output } = repository.vik(['doctor'], BOTH);
      assert.match(output, /não é confiável no Claude Code/);
      assert.match(output, /Antigravity CLI não informa o custo/);
    }));
});
