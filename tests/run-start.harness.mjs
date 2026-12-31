// "Execução iniciada": what the message lists, when it is sent, and to whom.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { openDatabase } from '../core/database.mjs';
import { findEventErrors } from '../core/event-format.mjs';
import { compose } from '../core/messages.mjs';
import { describeStart } from '../core/run-start.mjs';
import { phases } from './loop-support.mjs';
import { until } from './menu-support.mjs';
import { approve, finish, FOUR, patient, pendingFiles, withPending } from './pending-support.mjs';
import { roadmapOf } from './roadmap-support.mjs';
import { createRepository, ROADMAP, ROOT } from './support.mjs';
import { openWebhook } from './webhook-support.mjs';

const TYPE = 'run.started';
const DISCORD_LIMIT = 2000;
const TWO = [['alfa', '—'], ['beta', '—']];
const INDEPENDENT = [['alfa', '—'], ['beta', '—'], ['gama', '—']];

const render = ({ status, lines, action }) =>
  [
    `${status.symbol} ${status.text}`,
    ...lines.map(({ symbol, label, value, items = [] }) => [`${symbol} ${label}: ${value}`, ...items].join('\n')),
    `👉 ${action}`,
  ].join('\n');
const titled = (count, title = (number) => `Item ${number}`) => Array.from({ length: count }, (_, index) => title(index + 1));
const composed = (runs, out = []) => compose(TYPE, { starting: describeStart({ runs, out }) });
const itemsOf = ({ lines }, wanted) => lines.find(({ label }) => label === wanted)?.items;

/** The marks of the workflow that make the text longer, and the lines around the content. */
const escapeDiscord = (text) => text.replace(/[\\*_~`|<>#[\]]/g, '\\$&').replace(/^(\d+)\./gm, '$1\\.');
const discordText = ({ status, lines, action }) =>
  [
    `${status.symbol} **${status.text}** · ${'P'.repeat(60)}`,
    'Aviso atrasado, de 31/12 às 23:59',
    ...lines.map(({ symbol, label, value, items = [] }) => `\n${[`${symbol} **${label}:** ${escapeDiscord(value)}`, ...items.map(escapeDiscord)].join('\n')}\n`),
    `👉 ${action}`,
  ].join('\n\n');

describe('conteúdo', () => {
  it('o modelo do documento', () =>
    assert.equal(
      render(composed(['Cabeçalho e interações', 'Logo em 3D'], ['Área do cliente'])),
      `🚀 Execução iniciada
📋 Funcionalidades: 2
1. Cabeçalho e interações
2. Logo em 3D
⏸️ Ficam de fora: 1
• Área do cliente
👉 Acompanhe com \`tvk watch\`.`,
    ));

  it('nada fica de fora: a parte não existe', () => assert.deepEqual(composed(['Alfa']).lines.map(({ label }) => label), ['Funcionalidades']));

  it('nada a desenvolver: não há o que dizer', () => assert.equal(describeStart({ runs: [], out: ['Alfa'] }), null));

  it('25 funcionalidades: 20 e "e mais 5"', () => {
    const message = composed(titled(25));
    const items = itemsOf(message, 'Funcionalidades');
    assert.equal(message.lines[0].value, '25');
    assert.equal(items.length, 21);
    assert.deepEqual(items.slice(-2), ['20. Item 20', 'e mais 5']);
  });

  it('os 20 títulos somam as duas partes', () => {
    const message = composed(titled(18), titled(6));
    assert.equal(itemsOf(message, 'Funcionalidades').length, 18);
    assert.deepEqual(itemsOf(message, 'Ficam de fora'), ['• Item 1', '• Item 2', 'e mais 4']);
    // Without room for a title, the number is enough.
    const full = composed(titled(20), titled(3)).lines[1];
    assert.deepEqual(full, { symbol: '⏸️', label: 'Ficam de fora', value: '3' });
  });

  for (const [name, character] of [['comuns', 'x'], ['que o Discord escapa', '*'], ['com menção', '@'], ['fora do plano básico', '🚀']])
    it(`títulos longos, de caracteres ${name}: cabe no Discord`, () => {
      const long = () => character.repeat(400);
      const message = composed(titled(15, long), titled(10, long));
      const text = discordText(message);
      assert.ok(text.length <= DISCORD_LIMIT, String(text.length));
      assert.ok(itemsOf(message, 'Funcionalidades').every((item) => item.endsWith('…') && item.isWellFormed()));
    });

  it('título de tamanho comum sai inteiro, mesmo com 20', () => {
    const title = 'Formulário de contato com envio por e-mail e WhatsApp';
    assert.equal(itemsOf(composed(titled(20, () => title)), 'Funcionalidades')[0], `1. ${title}`);
  });

  it('menção continua legível e deixa de ser menção, e segredo não sai', () => {
    const [first, second] = itemsOf(composed(['Integração com @nestjs/bull & <b> *x*', 'API_KEY=abc123 no topo']), 'Funcionalidades');
    assert.equal(first, '1. Integração com @\u2060nestjs/bull & <b> *x*');
    assert.equal(second, '2. [oculto] no topo');
    const [line] = compose(TYPE, { feature: { name: 'Aviso para @everyone' } }).lines;
    assert.equal(line.value, 'Aviso para @\u2060everyone');
  });
});

describe('formato', () => {
  const errorsOf = (items) =>
    findEventErrors({ lines: [{ symbol: null, label: null, value: 'x', ...(items === undefined ? {} : { items }) }] }).includes('lines');
  it('a lista é opcional', () => assert.deepEqual([errorsOf(undefined), errorsOf(['1. Alfa'])], [false, false]));
  for (const [name, items] of [['vazia', []], ['que não é lista', 'x'], ['com item vazio', ['']], ['com item que não é texto', [1]], ['longa demais', titled(22)]])
    it(`recusa lista ${name}`, () => assert.ok(errorsOf(items)));
});

async function withProject(files, check) {
  const webhook = await openWebhook();
  const repository = createRepository(files);
  try {
    await check(repository, webhook);
  } finally {
    repository.remove();
  }
}
const started = (webhook) => webhook.received().map(({ body }) => body).filter(({ type }) => type === TYPE);
const listed = (event) => event.lines.map(({ label, value, items }) => [label, value, items]);
const retry = (repository, failures, name, env) => {
  const script = `import { retryExecution } from '${path.join(ROOT, 'core/execution.mjs')}';
    retryExecution({ root: process.cwd(), document: '${ROADMAP}' }, ${JSON.stringify(failures.map((failure) => ({ name: failure })))}, { action: 'restart', name: '${name}' });`;
  const { status, stderr } = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: repository.dir,
    env: { ...repository.env(), ...env },
    encoding: 'utf8',
  });
  assert.equal(status, 0, stderr);
};

describe('com roadmap', () => {
  it('uma entregue e duas pendentes: só as duas, na ordem, antes de qualquer outro aviso', () =>
    withProject(pendingFiles([['alfa', '—'], ['beta', '—'], ['gama', '2']], { drafts: ['beta'] }), (repository, webhook) => {
      // Only the first one can be delivered.
      repository.roadmap();
      approve(repository, 'beta');
      const { code, output } = repository.roadmap(webhook.env);
      assert.equal(code, 0, output);
      assert.deepEqual(webhook.types(), [TYPE, 'feature.completed', 'feature.completed', 'run.completed']);
      const [event] = started(webhook);
      assert.deepEqual(findEventErrors(event), []);
      assert.deepEqual(listed(event), [['Funcionalidades', '2', ['1. Beta', '2. Gama']]]);
      assert.deepEqual([event.feature, event.phase, event.attempt], [null, null, null]);

      // Everything delivered: there is nothing to start.
      assert.equal(repository.roadmap(webhook.env).code, 0);
      assert.equal(started(webhook).length, 1);
      assert.equal(webhook.types().at(-1), 'run.completed');
    }));

  it('sem aprovação e a que depende dela ficam de fora', async () => {
    const webhook = await openWebhook();
    await withPending(patient(pendingFiles(FOUR, { drafts: ['beta'] })), async (repository) => {
      assert.equal(repository.vik(['run'], webhook.env).code, 0);
      await finish(repository);
      assert.deepEqual(listed(started(webhook)[0]), [
        ['Funcionalidades', '2', ['1. Alfa', '2. Delta']],
        ['Ficam de fora', '2', ['• Beta', '• Gama']],
      ]);
    });
  });

  it('cancelada nas pendências, nada é enviado; iniciada, sai um só', async () => {
    const webhook = await openWebhook();
    await withPending(patient(pendingFiles(FOUR, { drafts: ['beta'] })), async (repository, open) => {
      const cancelled = open(['run'], webhook.env);
      await cancelled.see('3) Cancelar');
      cancelled.type('3\r');
      await cancelled.end();
      assert.deepEqual(webhook.types(), []);
      assert.ok(!existsSync(path.join(repository.dir, '.ralph/options.json')));

      const screen = open(['run'], webhook.env);
      await screen.see('3) Cancelar');
      screen.type('2\r');
      await until(() => webhook.types().includes('run.completed'), 'o fim');
      assert.equal(webhook.types()[0], TYPE);
      assert.equal(started(webhook).length, 1);
    });
  });

  it('tentar de novo: envia, e a que será pulada fica de fora com as dependentes', async () => {
    const webhook = await openWebhook();
    const features = [['alfa', '—'], ['beta', '—'], ['gama', '2']];
    await withPending(roadmapOf(features), async (repository) => {
      repository.vik(['run'], { FAKE_MODE: 'red', RALPH_MAX_ATTEMPTS: '1' });
      await finish(repository);
      retry(repository, ['alfa', 'beta'], 'alfa', webhook.env);
      await finish(repository);
      assert.deepEqual(listed(started(webhook)[0]), [
        ['Funcionalidades', '1', ['1. Alfa']],
        ['Ficam de fora', '2', ['• Beta', '• Gama']],
      ]);
    });
  });

  it('parada durante o envio: nenhuma funcionalidade começa', async () => {
    const webhook = await openWebhook();
    webhook.answerWith(200, { isSilent: true });
    await withPending(roadmapOf(INDEPENDENT), async (repository) => {
      assert.equal(repository.vik(['run'], webhook.env).code, 0);
      await until(() => webhook.types().length === 1, 'o aviso sair');
      repository.vik(['stop']);
      await finish(repository);
      assert.equal(repository.agentRuns(), 0);
      assert.deepEqual(webhook.types(), [TYPE]);
    });
  });

  it('com o webhook fora, a execução segue', () =>
    withProject(roadmapOf(TWO), (repository, webhook) => {
      const { code, output } = repository.roadmap({ ...webhook.env, RALPH_WEBHOOK_URL: 'http://127.0.0.1:9/' });
      assert.equal(code, 0, output);
    }));
});

describe('sem roadmap', () => {
  const named = (title) => ({ '.harness/phases.md': `# Fases: ${title}\n\n${phases()['.harness/phases.md']}` });

  it('só o título do documento, uma vez, e nada se já foi entregue', () =>
    withProject(named('contato com @ana'), (repository, webhook) => {
      const { code, output } = repository.loop(webhook.env);
      assert.equal(code, 0, output);
      assert.deepEqual(webhook.types(), [TYPE, 'run.completed']);
      const [event] = started(webhook);
      assert.deepEqual(findEventErrors(event), []);
      assert.deepEqual(listed(event), [['Funcionalidade', 'Contato com @\u2060ana', undefined]]);

      assert.equal(repository.loop(webhook.env).code, 0);
      assert.equal(started(webhook).length, 1);
    }));

  it('quem escolheu só os importantes não recebe', () =>
    withProject(phases(), (repository, webhook) => {
      const register = (channel, scope) => repository.vikWith(['notify'], ['2', '1', channel, scope, 's', '1'], webhook.env);
      register('123456789012345678', '1');
      register('223456789012345678', '2');
      assert.equal(repository.loop(webhook.env).code, 0);
      const events = webhook.received().map(({ body }) => body).filter(({ type }) => type !== 'test');
      assert.deepEqual(events.map(({ type, recipients }) => [type, recipients.length]), [[TYPE, 1], ['run.completed', 2]]);
      assert.equal(events[0].recipients[0].to, '123456789012345678');
      const db = openDatabase(repository.database);
      const { waiting } = db.prepare('SELECT count(*) AS waiting FROM events WHERE delivered_at IS NULL').get();
      db.close();
      assert.equal(waiting, 0);
    }));
});
