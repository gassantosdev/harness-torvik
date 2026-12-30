import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

import { openDatabase } from '../core/database.mjs';
import { findEventErrors } from '../core/notifications.mjs';
import { cleanAddress, maskAddress } from '../core/recipients.mjs';
import { phases } from './loop-support.mjs';
import { isAsking, until, withCountdown, withRun } from './menu-support.mjs';
import { roadmapOf } from './roadmap-support.mjs';
import { createRepository, ROOT } from './support.mjs';

const PHONE = '5521987654321';
const CHANNEL = '123456789012345678';
const TWO_PHASES = {
  '.harness/phases.md': '## Fase 1: tela\n\n| 1.1 A | t |\n\n## Fase 2: envio\n\n| 2.1 B | t |\n',
};
const servers = [];

/** A webhook of its own, so that the tests do not mix their events. */
async function openWebhook() {
  const folder = mkdtempSync(path.join(tmpdir(), 'harness-test-webhook-'));
  servers.push({ folder, child: spawn(process.execPath, [path.join(ROOT, 'tests/fake-webhook.mjs'), folder], { stdio: 'ignore' }) });
  await until(() => existsSync(path.join(folder, 'port')), 'o webhook abrir');
  const file = path.join(folder, 'received');
  const read = () => (existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : []);
  return {
    env: {
      RALPH_NOTIFY_CMD: undefined,
      RALPH_WEBHOOK_URL: `http://127.0.0.1:${readFileSync(path.join(folder, 'port'), 'utf8')}/`,
      RALPH_WEBHOOK_KEY: 'chave-falsa',
    },
    answerWith: (status) => writeFileSync(path.join(folder, 'status'), String(status)),
    received: read,
    types: () => read().map(({ body }) => body.type),
  };
}
after(() => {
  for (const { folder, child } of servers) {
    child.kill();
    rmSync(folder, { recursive: true, force: true });
  }
});

async function withProject(files, check) {
  const repository = createRepository(files);
  try {
    await check(repository);
  } finally {
    repository.remove();
  }
}
const inDatabase = (repository, action) => {
  const db = openDatabase(repository.database);
  try {
    return action(db);
  } finally {
    db.close();
  }
};
const pending = (repository) =>
  inDatabase(repository, (db) => db.prepare('SELECT type FROM events WHERE delivered_at IS NULL ORDER BY created_at').all().map(({ type }) => type));

describe('eventos', () => {
  it('documento com duas fases: cada situação gera um evento, no formato e sem destinatário cadastrado', async () => {
    const webhook = await openWebhook();
    await withProject(TWO_PHASES, (repository) => {
      const { code, output } = repository.loop(webhook.env);
      assert.equal(code, 0, output);
      const events = webhook.received();
      assert.deepEqual(webhook.types(), ['phase.completed', 'run.completed']);
      for (const { body, key } of events) {
        assert.deepEqual(findEventErrors(body), []);
        assert.equal(key, 'chave-falsa');
        assert.deepEqual(body.recipients, []);
      }
      const [{ body: phase }, { body: end }] = events;
      assert.deepEqual(phase.phase, { number: 1, total: 2, title: 'tela' });
      assert.deepEqual(phase.attempt, { number: 1, max: 3 });
      assert.equal(phase.costUsd, 0.75);
      assert.equal(phase.title, 'phases: fase 1 de 2 entregue');
      assert.equal(end.costUsd, 1.5);
      assert.notEqual(phase.id, end.id);
      assert.ok(!output.includes('chave-falsa'), output);
    });
  });

  it('roadmap: um aviso por funcionalidade e o resumo final', async () => {
    const webhook = await openWebhook();
    await withProject(roadmapOf([['alfa', '—'], ['beta', '1']]), (repository) => {
      assert.equal(repository.roadmap(webhook.env).code, 0);
      assert.deepEqual(webhook.types(), ['feature.completed', 'feature.completed', 'run.completed']);
      const titles = webhook.received().map(({ body }) => body.title);
      assert.deepEqual(titles, ['alfa entregue (1 de 2)', 'beta entregue (2 de 2)', 'Roadmap concluído: 2 funcionalidades']);
    });
  });

  it('falha com outra funcionalidade para rodar: pergunta, segue e resume', async () => {
    const webhook = await openWebhook();
    await withProject(roadmapOf([['alfa', '—'], ['beta', '—']]), (repository) => {
      repository.roadmap({ ...webhook.env, FAKE_MODE: 'red-odd', RALPH_MAX_ATTEMPTS: '1' });
      assert.deepEqual(webhook.types(), ['answer.waiting', 'feature.completed', 'run.failed']);
      const [{ body: question }, , { body: end }] = webhook.received();
      assert.equal(question.title, 'alfa falhou: o que fazer?');
      assert.match(question.details, /a fase 1 falhou.*\n.*Sem resposta, segue adiante/);
      assert.ok(Date.parse(question.until) > Date.parse(question.createdAt));
      assert.match(end.details, /^alfa: a fase 1 falhou/);
    });
  });

  it('esperando aprovação', async () => {
    const webhook = await openWebhook();
    await withProject(roadmapOf([['alfa', '—']]), (repository) => {
      const doc = '.harness/specs/fases-alfa.md';
      writeFileSync(path.join(repository.dir, doc), repository.read(doc).replace('**Status:** aprovada', ''));
      repository.roadmap(webhook.env);
      assert.deepEqual(webhook.types(), ['answer.waiting', 'run.failed']);
      assert.equal(webhook.received()[0].body.title, 'alfa espera a sua aprovação');
    });
  });

  it('esperando a cota: um aviso, mesmo com mais de uma tentativa', async () => {
    const webhook = await openWebhook();
    await withProject(phases(), (repository) => {
      const { code, output } = repository.loop({ ...webhook.env, FAKE_MODE: 'limit', FAKE_NO_QUOTA: '3' });
      assert.equal(code, 0, output);
      assert.deepEqual(webhook.types(), ['quota.waiting', 'run.completed']);
    });
  });

  it('parado pelo usuário não avisa', async () => {
    const webhook = await openWebhook();
    const env = { ...webhook.env, FAKE_MODE: 'red-odd', RALPH_MAX_ATTEMPTS: '1' };
    await withRun(withCountdown('5m', roadmapOf([['alfa', '—'], ['beta', '—']])), env, async (repository) => {
      await until(() => isAsking(repository), 'a pergunta');
      repository.vik(['stop']);
      assert.deepEqual(webhook.types(), ['answer.waiting']);
    });
  });

  it('segredo no motivo não sai no aviso', async () => {
    const webhook = await openWebhook();
    await withProject(phases(), (repository) => {
      repository.loop(webhook.env);
      const text = 'API_KEY=abc123 postgres://u:senha@host/x sk-aaaaaaaaaaaaaaaaaaaaaaaa';
      const run = inDatabase(repository, (db) => db.prepare('SELECT max(id) AS id FROM runs').get().id);
      repository.node(['core/notifications.mjs', 'run.failed', text], { ...webhook.env, TORVIK_RUN_ID: String(run) });
      const { details } = webhook.received().at(-1).body;
      assert.doesNotMatch(details, /abc123|senha@|sk-a/);
      assert.match(details, /\[oculto\]/);
    });
  });

  it('o formato recusa campo a mais, a menos ou errado', () => {
    assert.deepEqual(findEventErrors({ version: 1, code: 'x' }).slice(0, 2), ['code', 'id']);
    assert.ok(findEventErrors({ version: 2 }).includes('version'));
  });
});

describe('entrega', () => {
  it('com o n8n fora a execução segue, e na volta tudo chega uma vez, em ordem', async () => {
    const webhook = await openWebhook();
    await withProject(TWO_PHASES, (repository) => {
      const offline = { ...webhook.env, RALPH_WEBHOOK_URL: 'http://127.0.0.1:9/' };
      const { code, output } = repository.loop(offline);
      assert.equal(code, 0, output);
      assert.match(output, /notificação não entregue: o webhook não respondeu/);
      assert.deepEqual(pending(repository), ['phase.completed', 'run.completed']);

      webhook.answerWith(500);
      repository.vik(['notify'], webhook.env);
      assert.equal(pending(repository).length, 2);

      webhook.answerWith(200);
      inDatabase(repository, (db) => db.exec('UPDATE events SET created_at = created_at - 3600000'));
      repository.vikWith(['notify'], ['1'], webhook.env);
      repository.vikWith(['notify'], ['1'], webhook.env);
      const accepted = webhook.received().filter(({ status }) => status === 200);
      assert.deepEqual(accepted.map(({ body }) => body.type), ['phase.completed', 'run.completed']);
      assert.match(accepted[0].body.details, /^Aviso atrasado, de /);
      assert.deepEqual(pending(repository), []);
    });
  });
  it('aviso velho demais é descartado', async () => {
    const webhook = await openWebhook();
    await withProject(phases(), (repository) => {
      repository.loop({ ...webhook.env, RALPH_WEBHOOK_URL: 'http://127.0.0.1:9/' });
      inDatabase(repository, (db) => db.exec('UPDATE events SET created_at = created_at - 4 * 86400000'));
      repository.write('.harness/phases.md', '## Fase 1: outra\n\n| 1.1 A | t |\n');
      repository.git('switch', '-q', 'main');
      repository.loop(webhook.env);
      assert.equal(webhook.received().length, 1);
    });
  });
  it('desligado ou sem endereço, nada é guardado', async () => {
    await withProject(phases(), (repository) => {
      repository.loop();
      assert.deepEqual(pending(repository), []);
    });
    await withProject(phases(), (repository) => {
      assert.match(repository.loop({ RALPH_NOTIFY_CMD: undefined }).output, /sem notificação/);
      assert.deepEqual(pending(repository), []);
    });
  });
  it('o endereço pode valer para a máquina toda', async () => {
    const webhook = await openWebhook();
    await withProject(phases(), (repository) => {
      const folder = path.join(repository.dir, '../config/torvik');
      mkdirSync(folder, { recursive: true });
      writeFileSync(path.join(folder, '.env'), `RALPH_WEBHOOK_URL="${webhook.env.RALPH_WEBHOOK_URL}"\n`);
      repository.loop({ RALPH_NOTIFY_CMD: undefined });
      assert.deepEqual(webhook.types(), ['run.completed']);
    });
  });
});

describe('destinatários', () => {
  /** Add, WhatsApp by Evolution, the number, every notification, it arrived, leave. */
  const ADD = ['2', '3', '+55 (21) 98765-4321', '1'];

  it('cadastro com teste: fica no banco, e não no projeto nem na tela', async () => {
    const webhook = await openWebhook();
    await withProject(phases(), (repository) => {
      const { code, output } = repository.vikWith(['notify'], [...ADD, 's', '1'], webhook.env);
      assert.equal(code, 0, output);
      assert.match(output, /Cadastrado: WhatsApp \(Evolution\) …4321/);
      const [{ body }] = webhook.received();
      assert.equal(body.type, 'test');
      assert.deepEqual(findEventErrors(body), []);
      assert.deepEqual(body.recipients, [{ platform: 'whatsapp-evolution', to: PHONE }]);
      const run = repository.loop(webhook.env);
      assert.equal(run.code, 0, run.output);
      assert.deepEqual(webhook.received().at(-1).body.recipients, [{ platform: 'whatsapp-evolution', to: PHONE }]);
      for (const text of [run.output, output]) assert.ok(!text.includes(PHONE), text);
      assert.throws(() => repository.git('grep', '-q', PHONE));
      assert.equal(repository.search(PHONE), '');
      // The body kept in the database does not repeat it either.
      assert.equal(inDatabase(repository, (db) => db.prepare('SELECT count(*) AS n FROM events WHERE body LIKE ?').get(`%${PHONE}%`).n), 0);
    });
  });

  it('não chegou: corrige e testa de novo', async () => {
    const webhook = await openWebhook();
    await withProject(phases(), (repository) => {
      const answers = [...ADD, 'n', 's', '1', 'canal', CHANNEL, '2', 's', '1'];
      const { output } = repository.vikWith(['notify'], answers, webhook.env);
      assert.match(output, /Valor inválido/);
      assert.deepEqual(webhook.received().map(({ body }) => body.recipients[0].platform), ['whatsapp-evolution', 'discord']);
      const kept = inDatabase(repository, (db) => db.prepare('SELECT platform, address, scope FROM recipients').all().map((row) => ({ ...row })));
      assert.deepEqual(kept, [{ platform: 'discord', address: CHANNEL, scope: 'important' }]);
      // Only what needs the user, and the end.
      repository.write('.harness/phases.md', TWO_PHASES['.harness/phases.md']);
      repository.loop(webhook.env);
      assert.deepEqual(webhook.types().slice(2), ['run.completed']);
    });
  });

  it('formato de cada plataforma, e só o fim aparece', () => {
    assert.equal(cleanAddress('discord', '123'), null);
    assert.equal(cleanAddress('telegram', '-1001234567890'), '-1001234567890');
    assert.equal(cleanAddress('whatsapp-meta', '+55 21 98765-4321'), PHONE);
    assert.equal(cleanAddress('whatsapp-meta', '119999'), null);
    assert.equal(maskAddress(PHONE), '…4321');
  });
});
