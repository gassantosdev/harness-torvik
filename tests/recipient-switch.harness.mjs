// Switching a recipient off and on again, without registering it once more.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { openDatabase, readMigrations } from '../core/database.mjs';
import { phases } from './loop-support.mjs';
import { createRepository } from './support.mjs';
import { openWebhook } from './webhook-support.mjs';

const [PHONE, OTHER, THIRD] = ['5521987654321', '5511912345678', '5531988887777'];
const DOC = '.harness/phases.md';
const LEAVE = '1';
const ADD = '2';
/** With someone on: test, remove, switch off and, with someone off, switch on. */
const [TEST, OFF, ON] = ['3', '5', '6'];
/** With everybody off there is no test and nobody to switch off. */
const ON_ALONE = '4';
const ALL_OFF = /Todos os destinatários dos avisos estão desligados/;
const NOBODY = /Ninguém recebe os avisos deste projeto/;

const inDatabase = (repository, action, migrations) => {
  const db = openDatabase(repository.database, migrations);
  try {
    return action(db);
  } finally {
    db.close();
  }
};

/** Two phones registered, unless `phones` says otherwise, and the webhook without the test. */
async function withProject(check, phones = [PHONE, OTHER]) {
  const webhook = await openWebhook();
  const repository = createRepository(phases());
  const vik = (...answers) => {
    const { code, output } = repository.vikWith(['notify'], [...answers, LEAVE], webhook.env);
    assert.equal(code, 0, output);
    return output;
  };
  const refuse = (...addresses) =>
    webhook.answerWith(200, { refused: Object.fromEntries(addresses.map((address) => [address, 'channel-disconnected'])) });
  refuse();
  try {
    if (phones.length > 0) vik(ADD, '3', phones.join(','), '1', ...phones.map(() => 's'));
    let seen = webhook.received().length;
    /** Since the last call: the type and who should receive it. */
    const sent = () => {
      const events = webhook.received().slice(seen);
      seen += events.length;
      return events.map(({ body }) => [body.type, body.recipients.map(({ to }) => to)]);
    };
    const notify = (message) => {
      const runId = inDatabase(repository, (db) => db.prepare('SELECT max(id) AS id FROM runs').get().id);
      return repository.node(['core/notifications.mjs', 'run.failed', message, DOC], { ...webhook.env, TORVIK_RUN_ID: String(runId) });
    };
    await check({ repository, webhook, vik, sent, refuse, notify });
  } finally {
    repository.remove();
  }
}
const waiting = (repository) => inDatabase(repository, (db) => db.prepare('SELECT count(*) AS n FROM events WHERE delivered_at IS NULL').get().n);

describe('desligar e religar um destinatário', () => {
  it('desligado aparece na lista e não recebe aviso nem teste; religar não pergunta mais nada', () =>
    withProject(({ repository, webhook, vik, sent }) => {
      assert.match(vik(OFF, '1'), /WhatsApp …4321: todos os avisos \(desligado\)\n +WhatsApp …5678: todos os avisos\n/);
      assert.equal(repository.loop(webhook.env).code, 0);
      vik(TEST, 's');
      const events = sent();
      assert.deepEqual(events.map(([type]) => type), ['run.started', 'run.completed', 'test']);
      for (const [, to] of events) assert.deepEqual(to, [OTHER]);

      assert.match(vik(ON, '1').split('Quem religar?')[1], /Recebem os avisos deste projeto:\n +WhatsApp …4321: todos os avisos\n/);
      vik(TEST, 's', 's');
      assert.deepEqual(sent(), [['test', [PHONE, OTHER]]]);
    }));

  it('ao religar, o que ainda esperava não chega a quem estava desligado, e chega aos outros', () =>
    withProject(({ repository, webhook, vik, sent, refuse, notify }) => {
      vik(OFF, '1');
      refuse(OTHER);
      repository.loop(webhook.env);
      assert.equal(waiting(repository), 2);
      sent();
      refuse();
      vik(ON, '1');
      assert.deepEqual(sent(), [['run.started', [OTHER]], ['run.completed', [OTHER]]]);
      assert.equal(waiting(repository), 0);
      notify('parou');
      assert.deepEqual(sent(), [['run.failed', [PHONE, OTHER]]]);
    }));

  it('todos desligados de uma vez: nada é enviado nem guardado, nem a lista do workflow é chamada', () =>
    withProject(({ repository, webhook, vik, sent }) => {
      const output = vik(OFF, '1,2');
      assert.match(output, /Todos estão desligados, e ninguém recebe/);
      assert.doesNotMatch(output.split('Todos estão desligados')[1], /Enviar um teste|Desligar/);
      assert.equal(repository.loop(webhook.env).code, 0);
      assert.equal(waiting(repository), 0);
      assert.match(repository.vik(['doctor'], webhook.env).output, ALL_OFF);
      vik();
      assert.deepEqual(sent(), []);
      vik(ON_ALONE, '1,2');
      assert.deepEqual(sent(), []);
      assert.doesNotMatch(repository.vik(['doctor'], webhook.env).output, ALL_OFF);
    }));

  it('todos desligados com um aviso antigo esperando: ele também não sai', () =>
    withProject(({ repository, webhook, vik, sent, refuse }) => {
      refuse(PHONE, OTHER);
      repository.loop(webhook.env);
      assert.equal(waiting(repository), 2);
      sent();
      refuse();
      vik(OFF, '1,2');
      vik(ON_ALONE, '1,2');
      assert.deepEqual(sent(), []);
    }));

  it('sem ninguém cadastrado, o doctor diz outra coisa', () =>
    withProject(({ repository, webhook }) => {
      const { output } = repository.vik(['doctor'], webhook.env);
      assert.match(output, NOBODY);
      assert.doesNotMatch(output, ALL_OFF);
    }, []));

  it('cadastrar de novo o mesmo número religa, sem os avisos que esperavam', () =>
    withProject(({ repository, webhook, vik, sent, refuse }) => {
      vik(OFF, '1');
      refuse(OTHER);
      repository.loop(webhook.env);
      refuse();
      sent();
      assert.doesNotMatch(vik(ADD, '3', PHONE, '1', 's').split('Cadastrado')[1], /desligado/);
      assert.deepEqual(sent(), [['test', [PHONE]], ['run.started', [OTHER]], ['run.completed', [OTHER]]]);
    }));

  it('quem já estava cadastrado antes da migration continua ligado', () =>
    withProject(({ repository, vik }) => {
      inDatabase(
        repository,
        (db) => {
          db.prepare("INSERT INTO projects (id, name, root) VALUES ('teste', 'loja', ?)").run(repository.dir);
          db.prepare("INSERT INTO recipients (project_id, platform, address) VALUES ('teste', 'whatsapp', ?)").run(THIRD);
        },
        readMigrations().slice(0, 9),
      );
      assert.match(vik(), /Recebem os avisos deste projeto:\n +WhatsApp …7777: todos os avisos\n/);
    }, []));
});
