// The channels and the lists of recipients, and what happens to the old ones.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { openDatabase, readMigrations } from '../core/database.mjs';
import { readAddresses } from '../core/recipients.mjs';
import { phases } from './loop-support.mjs';
import { createRepository } from './support.mjs';
import { openWebhook } from './webhook-support.mjs';

const PHONE = '5521987654321';
const OTHER = '5511912345678';
const THIRD = '5531988887777';
const CHAT = '-1001234567890';
const CHANNEL = '123456789012345678';
const ADD = '2';
const TEST = '3';
const LEAVE = '1';
const [DISCORD, TELEGRAM, WHATSAPP] = ['1', '2', '3'];
const [ALL, IMPORTANT] = ['1', '2'];
const ARRIVED = 's';
const PROVIDERS = /evolution|meta\b/i;

async function withProject(check) {
  const webhook = await openWebhook();
  webhook.answerWith(200, { refused: {} });
  const repository = createRepository(phases());
  const vik = (...answers) => {
    const { code, output } = repository.vikWith(['notify'], [...answers, LEAVE], webhook.env);
    assert.equal(code, 0, output);
    assert.doesNotMatch(output, PROVIDERS);
    for (const address of [PHONE, OTHER, THIRD, CHAT, CHANNEL]) assert.ok(!output.includes(address), output);
    return output;
  };
  try {
    await check({ repository, webhook, vik });
  } finally {
    repository.remove();
  }
}
function inDatabase(file, action, migrations) {
  const db = openDatabase(file, migrations);
  try {
    return action(db);
  } finally {
    db.close();
  }
}
const rows = (db, sql) => db.prepare(sql).all().map((row) => ({ ...row }));
const saved = (repository) => inDatabase(repository.database, (db) => rows(db, 'SELECT platform, address, scope FROM recipients ORDER BY id'));
const sent = (webhook) => webhook.received().map(({ body }) => body.recipients.map(({ platform, to }) => [platform, to]));
const whatsapp = (address, scope = 'all') => ({ platform: 'whatsapp', address, scope });

describe('cadastro em mais de um canal', () => {
  it('pede os destinatários e os avisos de cada canal, e testa todos de uma vez', () =>
    withProject(({ repository, webhook, vik }) => {
      const output = vik(ADD, `${WHATSAPP}, ${DISCORD}`, PHONE, ALL, CHANNEL, IMPORTANT, ARRIVED, ARRIVED);
      assert.deepEqual(saved(repository), [whatsapp(PHONE), { platform: 'discord', address: CHANNEL, scope: 'important' }]);
      assert.deepEqual(sent(webhook), [[['whatsapp', PHONE], ['discord', CHANNEL]]]);
      assert.match(output, /Cadastrado: WhatsApp …4321[^]*Cadastrado: Discord …5678/);
    }));

  it('canal que não existe pergunta de novo, e repetido vale uma vez', () =>
    withProject(({ repository, vik }) => {
      const output = vik(ADD, '1,4', '3,3', PHONE, ALL, ARRIVED);
      assert.match(output, /Responda de 1 a 3/);
      assert.deepEqual(saved(repository), [whatsapp(PHONE)]);
    }));

  it('desistir no segundo canal não grava o primeiro', () =>
    withProject(({ repository, webhook }) => {
      repository.vikWith(['notify'], [ADD, '3,1', PHONE, ALL], webhook.env);
      assert.deepEqual(saved(repository), []);
      assert.deepEqual(webhook.received(), []);
    }));
});

describe('lista de destinatários', () => {
  it('números com espaços e parênteses, e um repetido, viram dois', () =>
    withProject(({ repository, webhook, vik }) => {
      vik(ADD, WHATSAPP, `+55 (21) 98765-4321, ${OTHER}, ${PHONE},`, IMPORTANT, ARRIVED, ARRIVED);
      assert.deepEqual(saved(repository), [whatsapp(PHONE, 'important'), whatsapp(OTHER, 'important')]);
      assert.deepEqual(sent(webhook), [[['whatsapp', PHONE], ['whatsapp', OTHER]]]);
    }));

  it('item inválido: nada é gravado, e a tela diz a posição, sem o valor', () =>
    withProject(({ repository, webhook }) => {
      const { output } = repository.vikWith(['notify'], [ADD, WHATSAPP, `${PHONE}, 4477`], webhook.env);
      assert.match(output, /Valor inválido na posição 2\. Nada foi gravado\. .*DDI e DDD/);
      assert.ok(!output.includes('4477'), output);
      assert.deepEqual(saved(repository), []);
    }));

  it('o que cada canal aceita', () => {
    assert.deepEqual(readAddresses('telegram', `${CHAT}, 12345678`), { addresses: [CHAT, '12345678'] });
    assert.deepEqual(readAddresses('discord', CHANNEL), { addresses: [CHANNEL] });
    assert.match(readAddresses('whatsapp', 'a, b').problem, /nas posições 1, 2\./);
    assert.match(readAddresses('discord', `${CHANNEL}, ${CHANNEL}`).problem, /cada cadastro recebe um canal/);
    for (const platform of ['discord', 'telegram', 'whatsapp'])
      for (const text of ['', ' ', ' , ,']) assert.match(readAddresses(platform, text).problem, /^Informe/);
  });

  it('lista vazia pergunta de novo', () =>
    withProject(({ repository, vik }) => {
      assert.match(vik(ADD, TELEGRAM, '', CHAT, ALL, ARRIVED), /Informe pelo menos um/);
      assert.deepEqual(saved(repository), [{ platform: 'telegram', address: CHAT, scope: 'all' }]);
    }));
});

describe('teste de todos os cadastrados', () => {
  it('mostra os dois resultados e corrige só o recusado, que é testado sozinho', () =>
    withProject(({ repository, webhook, vik }) => {
      vik(ADD, WHATSAPP, `${PHONE}, ${OTHER}`, IMPORTANT, ARRIVED, ARRIVED);
      webhook.answerWith(200, { refused: { [OTHER]: 'invalid-recipient' } });
      const output = vik(TEST, ARRIVED, 's', THIRD, ARRIVED);
      assert.match(output, /WhatsApp …4321: o canal aceitou/);
      assert.match(output, /WhatsApp …5678: não entregue: o canal não aceitou o destinatário/);
      assert.equal(output.match(/Corrigir/g).length, 1);
      assert.match(output, /Corrigir WhatsApp …5678/);
      assert.deepEqual(saved(repository), [whatsapp(PHONE, 'important'), whatsapp(THIRD, 'important')]);
      assert.deepEqual(sent(webhook).slice(1), [[['whatsapp', PHONE], ['whatsapp', OTHER]], [['whatsapp', THIRD]]]);
    }));

  it('desistir da correção mantém o que estava cadastrado', () =>
    withProject(({ repository, webhook }) => {
      webhook.answerWith(200, { refused: { whatsapp: 'invalid-recipient' } });
      repository.vikWith(['notify'], [ADD, WHATSAPP, PHONE, ALL, 's'], webhook.env);
      assert.deepEqual(saved(repository), [whatsapp(PHONE)]);
    }));

  it('corrigir para um número que também foi recusado e depois corrigido não testa o que saiu', () =>
    withProject(({ repository, webhook, vik }) => {
      webhook.answerWith(200, { refused: { [PHONE]: 'invalid-recipient', [OTHER]: 'invalid-recipient' } });
      vik(ADD, WHATSAPP, `${PHONE}, ${OTHER}`, ALL, 's', OTHER, 's', THIRD, ARRIVED);
      assert.deepEqual(saved(repository), [whatsapp(THIRD)]);
      assert.deepEqual(sent(webhook).at(-1), [['whatsapp', THIRD]]);
    }));
});

describe('cadastros antigos do WhatsApp', () => {
  const BEFORE = readMigrations().slice(0, 7);
  const BOTH_REFUSED = 'evento-2';

  /** The same number on both, with the scopes in both orders, and what each one answered. */
  function fill(db, root) {
    db.prepare("INSERT INTO projects VALUES ('teste', 'loja', ?), ('outro', 'outra', '/outra')").run(root);
    const add = db.prepare('INSERT INTO recipients VALUES (?, ?, ?, ?, ?)');
    add.run(1, 'teste', 'whatsapp-evolution', PHONE, 'important');
    add.run(2, 'teste', 'discord', CHANNEL, 'important');
    add.run(3, 'teste', 'whatsapp-meta', PHONE, 'all');
    add.run(4, 'teste', 'whatsapp-evolution', OTHER, 'all');
    add.run(5, 'teste', 'whatsapp-meta', OTHER, 'important');
    add.run(6, 'teste', 'whatsapp-meta', THIRD, 'important');
    add.run(7, 'outro', 'whatsapp-meta', PHONE, 'important');
    const event = db.prepare("INSERT INTO events (id, project_id, type, body, created_at) VALUES (?, 'teste', 'run.completed', ?, ?)");
    for (const id of ['evento-1', BOTH_REFUSED]) event.run(id, JSON.stringify({ id, type: 'run.completed', details: '' }), Date.now());
    const deliver = db.prepare('INSERT INTO deliveries VALUES (?, ?, ?, ?)');
    deliver.run('evento-1', 1, null, 'channel-disconnected');
    deliver.run('evento-1', 3, 1000, null);
    for (const [index, id] of [2, 4, 5, 6].entries()) deliver.run('evento-1', id, 2000 + index, null);
    deliver.run(BOTH_REFUSED, 1, null, 'no-response');
    deliver.run(BOTH_REFUSED, 3, null, 'invalid-recipient');
    for (const id of [2, 4, 6]) deliver.run(BOTH_REFUSED, id, 3000, null);
  }

  it('viram um canal só, sem repetir número, com a escolha mais ampla e as entregas de cada um', () =>
    withProject(({ repository }) => {
      inDatabase(repository.database, (db) => fill(db, repository.dir), BEFORE);
      inDatabase(repository.database, (db) => {
        assert.deepEqual(rows(db, 'SELECT id, project_id AS project, platform, address, scope FROM recipients ORDER BY id'), [
          { id: 1, project: 'teste', ...whatsapp(PHONE) },
          { id: 2, project: 'teste', platform: 'discord', address: CHANNEL, scope: 'important' },
          { id: 4, project: 'teste', ...whatsapp(OTHER) },
          { id: 6, project: 'teste', ...whatsapp(THIRD, 'important') },
          { id: 7, project: 'outro', ...whatsapp(PHONE, 'important') },
        ]);
        const deliveries = rows(db, 'SELECT event_id AS event, recipient_id AS id, delivered_at AS at, error FROM deliveries ORDER BY event_id, recipient_id');
        assert.deepEqual(deliveries.filter(({ event }) => event === 'evento-1'), [
          { event: 'evento-1', id: 1, at: 1000, error: null },
          { event: 'evento-1', id: 2, at: 2000, error: null },
          { event: 'evento-1', id: 4, at: 2002, error: null },
          { event: 'evento-1', id: 6, at: 2003, error: null },
        ]);
        const refused = deliveries.filter(({ event, at }) => event === BOTH_REFUSED && at === null);
        assert.equal(refused.length, 1);
        assert.ok(refused[0].id === 1 && refused[0].error);
        assert.deepEqual(rows(db, 'PRAGMA foreign_key_check'), []);
        // Removing someone still takes their deliveries along.
        db.exec('DELETE FROM recipients WHERE id = 1');
        assert.deepEqual(rows(db, 'SELECT * FROM deliveries WHERE recipient_id = 1'), []);
        assert.throws(() => db.exec("INSERT INTO recipients (project_id, platform, address) VALUES ('teste', 'whatsapp-meta', '1')"), /CHECK/);
      });
    }));

  it('o aviso que esperava vai só para quem ainda não recebeu', () =>
    withProject(({ repository, webhook, vik }) => {
      inDatabase(repository.database, (db) => fill(db, repository.dir), BEFORE);
      vik();
      assert.deepEqual(webhook.received().map(({ body }) => [body.id, body.recipients]), [[BOTH_REFUSED, [{ platform: 'whatsapp', to: PHONE }]]]);
      vik();
      assert.equal(webhook.received().length, 1);
    }));
});
