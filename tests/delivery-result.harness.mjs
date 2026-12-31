// What the channels answered: who received, who tries again and what the user reads.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { describe, it } from 'node:test';

import { openDatabase } from '../core/database.mjs';
import { readResponse } from '../core/webhook-response.mjs';
import { phases } from './loop-support.mjs';
import { until } from './menu-support.mjs';
import { createRepository, ROOT } from './support.mjs';
import { openWebhook } from './webhook-support.mjs';

const PHONE = '5521987654321';
const CHANNEL = '123456789012345678';
const OTHER_CHANNEL = '987654321987654321';
const PRIVATE = [PHONE, CHANNEL, OTHER_CHANNEL, 'chave-falsa'];
const OFFLINE = 'http://127.0.0.1:9/';
const ACCEPTED = { refused: {} };
/** Add, the platform, the address and every notification. */
/** Only the important ones: of a run with one phase, they receive only the end. */
const DISCORD = ['2', '1', CHANNEL, '2'];
const WHATSAPP = ['2', '3', PHONE, '2'];
const ARRIVED = 's';
const LEAVE = '1';

async function withProject(check) {
  const webhook = await openWebhook();
  const repository = createRepository(phases());
  try {
    await check(repository, webhook);
  } finally {
    repository.remove();
  }
}
function query(repository, sql) {
  const db = openDatabase(repository.database);
  try {
    return db.prepare(sql).all().map((row) => ({ ...row }));
  } finally {
    db.close();
  }
}
const countPending = (repository) => query(repository, 'SELECT id FROM events WHERE delivered_at IS NULL').length;
const hidesPrivate = (text) => PRIVATE.forEach((value) => assert.ok(!text.includes(value), text));
const register = (repository, webhook, ...answers) => repository.vikWith(['notify'], [...answers, LEAVE], webhook.env);
const events = (webhook) => webhook.received().filter(({ body }) => body.type !== 'test').map(({ body }) => body);
const platforms = ({ recipients }) => recipients.map(({ platform }) => platform);

describe('leitura da resposta', () => {
  const read = (results, count = 2) => readResponse(200, JSON.stringify({ results }), count);
  const accepted = (index) => ({ index, status: 'accepted' });

  it('um resultado por destinatário, em qualquer ordem', () => {
    const results = [{ index: 1, status: 'refused', cause: 'invalid-recipient' }, accepted(0)];
    assert.deepEqual(read(results), { failure: null, causes: [null, 'invalid-recipient'], isConfirmed: true });
  });

  it('sem os resultados: aceito, sem confirmação', () => {
    for (const text of ['', '{}', '{"message":"Workflow was started"}'])
      assert.deepEqual(readResponse(200, text, 1), { failure: null, causes: [null], isConfirmed: false });
  });

  it('fora do formato: erro desconhecido para todos', () => {
    for (const text of ['<html>', '{"results":null}', '{"results":{}}'])
      assert.deepEqual(readResponse(200, text, 2).causes, ['unknown-error', 'unknown-error'], text);
  });

  it('resultado que falta, repetido ou desconhecido: erro desconhecido só para ele', () => {
    const wrong = [
      [],
      [accepted(1), accepted(1)],
      [null, accepted('1')],
      [{ index: 1, status: 'sent' }],
      [{ index: 1, status: 'refused' }],
      [{ index: 1, status: 'refused', cause: 'outra' }],
      [{ index: 1, status: 'refused', cause: 'toString' }],
      // Only the harness finds these out.
      [{ index: 1, status: 'refused', cause: 'key-refused' }],
      [{ index: 1, status: 'refused', cause: 'command-failed' }],
    ];
    for (const results of wrong) assert.deepEqual(read([accepted(0), ...results]).causes, [null, 'unknown-error'], JSON.stringify(results));
  });

  it('o status do HTTP vale para todos', () => {
    const cases = { 401: 'key-refused', 403: 'key-refused', 404: 'workflow-not-found', 500: 'unknown-error' };
    for (const [status, cause] of Object.entries(cases))
      assert.deepEqual(readResponse(Number(status), '{}', 1), { failure: cause, causes: [cause], isConfirmed: false });
  });
});

describe('resultado por destinatário', () => {
  it('só quem falhou recebe de novo, e nada pessoal sai na tela nem no erro guardado', () =>
    withProject((repository, webhook) => {
      webhook.answerWith(200, ACCEPTED);
      register(repository, webhook, ...DISCORD, ARRIVED, ...WHATSAPP, ARRIVED);
      webhook.answerWith(200, { refused: { discord: 'channel-disconnected' } });
      const { code, output } = repository.loop(webhook.env);
      assert.equal(code, 0, output);
      assert.match(output, /notificação não entregue: o canal está desconectado/);
      const rows = 'SELECT platform, deliveries.delivered_at IS NOT NULL AS isDelivered, error FROM deliveries JOIN recipients ON recipients.id = recipient_id ORDER BY platform';
      assert.deepEqual(query(repository, rows), [
        { platform: 'discord', isDelivered: 0, error: 'channel-disconnected' },
        { platform: 'whatsapp', isDelivered: 1, error: null },
      ]);
      assert.equal(countPending(repository), 1);

      webhook.answerWith(200, ACCEPTED);
      const again = register(repository, webhook);
      register(repository, webhook);
      const [first, second, ...others] = events(webhook);
      assert.deepEqual([platforms(first), platforms(second), others], [['discord', 'whatsapp'], ['discord'], []]);
      assert.equal(first.id, second.id);
      assert.equal(countPending(repository), 0);
      for (const text of [output, again.output, JSON.stringify(query(repository, 'SELECT error FROM deliveries'))]) hidesPrivate(text);
    }));

  it('removido quem falhou, o aviso não volta para quem já recebeu', () =>
    withProject((repository, webhook) => {
      webhook.answerWith(200, ACCEPTED);
      register(repository, webhook, ...DISCORD, ARRIVED, ...WHATSAPP, ARRIVED);
      webhook.answerWith(200, { refused: { discord: 'invalid-recipient' } });
      repository.loop(webhook.env);
      register(repository, webhook, '4', '1');
      assert.equal(events(webhook).length, 1);
      assert.equal(countPending(repository), 0);
    }));
});

describe('vik notify diz o que aconteceu', () => {
  const CASES = [
    ['chave recusada', [403], /o n8n recusou a chave\. .*`vik config`/],
    ['workflow não encontrado', [404], /o n8n não encontrou o workflow\. .*endereço/],
    ['canal desconectado', [200, { refused: { discord: 'channel-disconnected' } }], /o canal está desconectado\. Conecte/],
    ['credencial do canal', [200, { refused: { discord: 'channel-credential-refused' } }], /o canal recusou a credencial do n8n\. Corrija/],
    ['canal sem resposta', [200, { refused: { discord: 'no-response' } }], /sem resposta do webhook ou do canal\. Confira/],
    ['erro desconhecido', [500, { text: 'detalhe interno' }], /erro desconhecido\. Veja a execução/],
  ];
  for (const [name, answer, message] of CASES)
    it(`${name}: mostra a causa e mantém sem confirmação`, () =>
      withProject((repository, webhook) => {
        webhook.answerWith(...answer);
        const { code, output } = register(repository, webhook, ...DISCORD);
        assert.equal(code, 0, output);
        assert.match(output, message);
        assert.match(output, /mantido sem confirmação: Discord …5678/);
        assert.doesNotMatch(output, /Cadastrado|Corrigir|Chegou|detalhe interno/);
        if (name === 'chave recusada') assert.doesNotMatch(output, /endereço|Chave do webhook/);
        hidesPrivate(output);
        assert.equal(query(repository, 'SELECT id FROM recipients').length, 1);
      }));

  it('destinatário inválido: oferece corrigir', () =>
    withProject((repository, webhook) => {
      webhook.answerWith(200, { refused: { discord: 'invalid-recipient' } });
      const { output } = register(repository, webhook, ...DISCORD, 's', OTHER_CHANNEL, 'n');
      assert.match(output, /o canal não aceitou o destinatário\. Confira/);
      assert.match(output, /mantido sem confirmação: Discord …4321/);
      assert.deepEqual(query(repository, 'SELECT address FROM recipients'), [{ address: OTHER_CHANNEL }]);
    }));

  it('n8n fora do ar ou sem endereço: mantém sem confirmação', () =>
    withProject((repository) => {
      const offline = { RALPH_NOTIFY_CMD: undefined, RALPH_WEBHOOK_URL: OFFLINE };
      assert.match(register(repository, { env: offline }, ...DISCORD).output, /sem resposta do webhook[^]*mantido sem confirmação/);
      const { output } = register(repository, { env: { RALPH_NOTIFY_CMD: undefined } }, ...WHATSAPP);
      assert.match(output, /não dá para testar[^]*mantido sem confirmação/);
      assert.doesNotMatch(output, /Cadastrado/);
    }));

  it('aceito pelo canal, ou sem confirmação dele: a tela diz qual dos dois', () =>
    withProject((repository, webhook) => {
      const unconfirmed = /o canal não confirmou/;
      assert.match(register(repository, webhook, ...DISCORD, ARRIVED).output, unconfirmed);
      repository.loop(webhook.env);
      assert.equal(countPending(repository), 0);
      webhook.answerWith(200, ACCEPTED);
      const { output } = register(repository, webhook, ...WHATSAPP, ARRIVED);
      assert.match(output, /WhatsApp …4321: o canal aceitou a mensagem de teste/);
      assert.doesNotMatch(output, unconfirmed);
    }));
});

describe('espera', () => {
  it('sem endereço e com destinatário, o aviso é guardado e chega depois de configurar', () =>
    withProject((repository, webhook) => {
      const without = { RALPH_NOTIFY_CMD: undefined };
      register(repository, { env: without }, ...DISCORD);
      assert.equal(repository.loop(without).code, 0);
      assert.equal(countPending(repository), 2);
      register(repository, webhook);
      assert.deepEqual(webhook.types(), ['run.completed']);
      assert.equal(countPending(repository), 0);
    }));

  it('webhook mudo: a execução termina, o aviso fica, e outro processo não o envia ao mesmo tempo', () =>
    withProject(async (repository, webhook) => {
      webhook.answerWith(200, ACCEPTED);
      register(repository, webhook, ...DISCORD, ARRIVED);
      webhook.answerWith(200, { isSilent: true });
      const env = { ...repository.env(), ...webhook.env };
      delete env.RALPH_NOTIFY_CMD;
      const loop = spawn('bash', [path.join(ROOT, 'core/loop.sh'), '.harness/phases.md'], { cwd: repository.dir, env, stdio: 'ignore' });
      const ended = new Promise((resolve) => loop.on('close', resolve));
      await until(() => events(webhook).length === 1, 'o aviso sair');
      // Longer than a reservation that did not follow the wait.
      await new Promise((resolve) => setTimeout(resolve, 20_000));
      register(repository, webhook);
      assert.equal(events(webhook).length, 1);

      assert.equal(await ended, 0);
      assert.equal(countPending(repository), 1);
      webhook.answerWith(200, ACCEPTED);
      register(repository, webhook);
      assert.equal(events(webhook).length, 2);
      assert.equal(countPending(repository), 0);
    }));
});
