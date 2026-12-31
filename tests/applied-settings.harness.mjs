// "Harness configurado": what the message says, when it is sent, and to whom.
import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, it } from 'node:test';

import { describeSettings } from '../core/applied-settings.mjs';
import { parseConfig } from '../core/config.mjs';
import { openDatabase } from '../core/database.mjs';
import { compose } from '../core/messages.mjs';
import { findEventErrors } from '../core/notifications.mjs';
import { createProject, manifest } from './project-support.mjs';
import { CONFIG } from './support.mjs';
import { openWebhook } from './webhook-support.mjs';

const TYPE = 'harness.configured';
const PHONE = '5521987654321';
const OTHER = '5511912345678';
const CHANNEL = '123456789012345678';
const KEY = 'chave-secreta';
const REMOTE = 'DATABASE_URL=postgres://loja:senha@db.example.com/loja\n';
const LOCAL = 'DATABASE_URL=postgres://loja:senha@localhost/loja\n';
const NEXT = { 'package.json': manifest({ lint: 'eslint .' }, { next: '^16' }), '.gitignore': '.env\n' };
const WITH_DATABASE = { ...NEXT, '.env.example': 'DATABASE_URL=\n' };
const WHEN_FIXED = /A mensagem com a configuração sai quando o `vik doctor` passar/;

const [ALL, IMPORTANT] = ['1', '2'];
/** Name, architecture, personal data and confirmation. */
const ANSWERS = ['', '', 'n', ''];
const DISCORD = ['1', CHANNEL];

const WHATSAPP = { platform: 'whatsapp', address: PHONE, scope: 'all' };
const RECIPIENTS = [WHATSAPP, { ...WHATSAPP, address: OTHER }, { platform: 'discord', address: CHANNEL, scope: 'all' }];
const configOf = (changes) => parseConfig(JSON.stringify({ ...CONFIG, onFailure: {}, ...changes }));
const composed = (changes, recipients = RECIPIENTS) => compose(TYPE, { settings: describeSettings(configOf(changes), recipients) });
const render = ({ status, lines, action }) =>
  [`${status.symbol} ${status.text}`, ...lines.map(({ symbol, label, value }) => `${symbol} ${label}: ${value}`), `👉 ${action}`].join('\n');
const lineOf = (label, changes, recipients) => composed(changes, recipients).lines.find((line) => line.label === label)?.value;

describe('conteúdo', () => {
  it('uma configuração completa gera as linhas do modelo, na ordem', () =>
    assert.equal(
      render(
        composed({
          personalData: true,
          checks: [...CONFIG.checks, { name: 'e2e', run: 'npm run test:e2e', when: 'last-phase' }],
          limits: { maxCostUsd: 10 },
          git: { openPr: true },
          protect: { blankEnv: ['STRIPE_SECRET'] },
        }),
      ),
      `⚙️ Harness configurado
🧱 Projeto: Next.js · sem arquitetura definida
✔️ Checagens: lint, testes, build, e2e
🤖 Modelos: sonnet implementa · opus revisa
🔁 Limites: 3 tentativas · 30 min por sessão · 💰 US$ 10
⏳ Esperas: 5 min na falha · até 5 h pela cota
🌿 Git: parte de main · abre PR
🛡️ Proteções: dados pessoais · variáveis escondidas do agente
🔔 Avisos: WhatsApp (2), Discord (1)
👉 Para alterar, use \`vik config\`.`,
    ));

  it('o que não foi configurado não aparece', () => {
    const { lines } = composed({ checks: [] }, [WHATSAPP]);
    assert.deepEqual(lines.map(({ label }) => label), ['Projeto', 'Modelos', 'Limites', 'Esperas', 'Git', 'Avisos']);
    assert.equal(lineOf('Limites', {}), '3 tentativas · 30 min por sessão');
    assert.equal(lineOf('Git', {}), 'parte de main');
  });

  it('arquitetura, singular, unidades e centavos', () => {
    assert.equal(lineOf('Projeto', { architecture: 'feature-folders' }), 'Next.js · Pastas por funcionalidade');
    assert.equal(lineOf('Projeto', { preset: 'nestjs', architecture: 'docs/arquitetura.md' }), 'NestJS · docs/arquitetura.md');
    assert.equal(lineOf('Limites', { limits: { attempts: 1, timeout: '1h', maxCostUsd: 7.5 } }), '1 tentativa · 1 h por sessão · 💰 US$ 7,50');
    assert.equal(lineOf('Esperas', { onFailure: { countdown: '45s' } }), '45 s na falha · até 5 h pela cota');
  });

  it('proteções: só os tipos, sem nome de variável, pasta nem comando', () =>
    assert.equal(
      lineOf('Proteções', {
        personalData: true,
        protect: { localEnv: ['DATABASE_URL'], blankEnv: ['STRIPE_SECRET'], paths: ['infra'], appendOnly: ['evals'], commands: ['npm publish'] },
      }),
      'dados pessoais · variáveis só desta máquina · variáveis escondidas do agente · pastas proibidas · pastas que só recebem arquivos · comandos proibidos',
    ));
});

const inDatabase = (project, action) => {
  const db = openDatabase(path.join(project.dir, '../data/torvik/torvik.db'));
  try {
    return action(db);
  } finally {
    db.close();
  }
};
const kept = (project) => inDatabase(project, (db) => db.prepare('SELECT type, body, delivered_at AS deliveredAt FROM events').all());
const settingsSent = (webhook) => webhook.received().map(({ body }) => body).filter(({ type }) => type === TYPE);

/** `init` registers these, one channel for each group of answers. */
async function withInit(files, check) {
  const webhook = await openWebhook();
  webhook.answerWith(200, { refused: {} });
  const env = { RALPH_NOTIFY_CMD: undefined };
  const project = createProject(files);
  const run = (args, answers) => project.vik(args, answers, env);
  try {
    await check({
      project,
      webhook,
      init: (channel = [...DISCORD, ALL, 's']) => run(['init'], [...ANSWERS, 's', webhook.url, KEY, ...channel]),
      initAlone: () => run(['init'], [...ANSWERS, 'n']),
      vik: (args, answers) => run(args, answers),
    });
  } finally {
    project.remove();
  }
}

describe('fim do vik init', () => {
  it('sem erro, mesmo com observações do doctor: chega uma mensagem, no formato do evento', () =>
    withInit(NEXT, ({ project, webhook, init }) => {
      const { code, output } = init();
      assert.equal(code, 0, output);
      assert.match(output, /Observações/i);
      assert.match(output, /Configuração enviada/);
      assert.deepEqual(webhook.types(), ['test', TYPE]);
      const [event] = settingsSent(webhook);
      assert.deepEqual(findEventErrors(event), []);
      assert.equal(event.project, 'Loja');
      assert.equal(event.lines.at(-1).value, 'Discord (1)');
      assert.equal(kept(project).filter(({ deliveredAt }) => deliveredAt).length, 1);
    }));

  it('quem escolheu só os importantes também recebe', () =>
    withInit(NEXT, ({ webhook, init }) => {
      const { output } = init(['1,3', CHANNEL, ALL, `${PHONE},${OTHER}`, IMPORTANT, 's', 's', 's']);
      const [event] = settingsSent(webhook);
      assert.ok(event, output);
      assert.deepEqual(event.recipients.map(({ to }) => to), [CHANNEL, PHONE, OTHER]);
    }));

  it('sem destinatário: nada é enviado nem guardado', () =>
    withInit(NEXT, ({ project, webhook, initAlone, vik }) => {
      const { code, output } = initAlone();
      assert.equal(code, 0, output);
      assert.equal(vik(['doctor']).code, 0);
      assert.deepEqual([webhook.received(), kept(project)], [[], []]);
    }));

  it('sem resposta do webhook: o init termina, e a mensagem vai depois', () =>
    withInit(NEXT, ({ webhook, init, vik }) => {
      webhook.answerWith(500);
      const { code, output } = init([...DISCORD, ALL, 'n']);
      assert.equal(code, 0, output);
      assert.match(output, /Há avisos esperando/);
      assert.match(output, /Próximo passo/);
      webhook.answerWith(200, { refused: {} });
      vik(['notify'], ['1']);
      const events = settingsSent(webhook);
      assert.equal(events.length, 2);
      assert.equal(events[0].id, events[1].id);
    }));

  it('chave, endereço, telefone e nome de variável não aparecem', () =>
    withInit({ ...WITH_DATABASE, '.env': LOCAL }, ({ webhook, init }) => {
      const { output } = init(['3', PHONE, ALL, 's']);
      const [{ recipients, ...event }] = settingsSent(webhook);
      assert.equal(recipients.length, 1, output);
      const text = JSON.stringify(event);
      assert.match(text, /variáveis só desta máquina/);
      for (const secret of [KEY, webhook.url, '127.0.0.1', PHONE, PHONE.slice(-4), 'DATABASE_URL', 'senha', 'localhost'])
        assert.ok(!text.includes(secret), `${secret} em ${text}`);
    }));
});

describe('com erro no init', () => {
  const FILES = { ...WITH_DATABASE, '.env': REMOTE };

  it('nada é enviado, e a tela diz o que corrigir; o primeiro doctor sem erro envia uma vez', () =>
    withInit(FILES, ({ project, webhook, init, vik }) => {
      const { code, output } = init();
      assert.equal(code, 0, output);
      assert.match(output, /DATABASE_URL não aponta para esta máquina/);
      assert.match(output, WHEN_FIXED);
      assert.deepEqual([webhook.types(), kept(project)], [['test'], []]);

      const failed = vik(['doctor']);
      assert.equal(failed.code, 1, failed.output);
      assert.match(failed.output, WHEN_FIXED);
      assert.deepEqual(webhook.types(), ['test']);

      project.write('.env', LOCAL);
      const passed = vik(['doctor']);
      assert.equal(passed.code, 0, passed.output);
      assert.match(passed.output, /Configuração enviada/);
      assert.deepEqual(webhook.types(), ['test', TYPE]);

      const again = vik(['doctor']);
      assert.doesNotMatch(again.output, /Configuração enviada|mensagem com a configuração/);
      assert.deepEqual(webhook.types(), ['test', TYPE]);
    }));

  it('sem destinatário, a tela não promete a mensagem, e cadastrar depois não a envia', () =>
    withInit(FILES, ({ project, webhook, initAlone, vik }) => {
      assert.doesNotMatch(initAlone().output, WHEN_FIXED);
      project.write('.env', `${LOCAL}`);
      project.write('../home/.config/torvik/.env', `RALPH_WEBHOOK_URL=${webhook.url}\n`);
      vik(['notify'], ['2', ...DISCORD, ALL, 's', '1']);
      assert.equal(vik(['doctor']).code, 0);
      assert.deepEqual(webhook.types(), ['test']);
    }));
});

it('projeto configurado antes: nem o vik doctor nem o vik config enviam', () =>
  withInit({ ...NEXT, 'torvik.config.json': JSON.stringify({ ...CONFIG, checks: [] }) }, ({ project, webhook, vik }) => {
    project.write('../home/.config/torvik/.env', `RALPH_WEBHOOK_URL=${webhook.url}\n`);
    vik(['notify'], ['2', ...DISCORD, ALL, 's', '1']);
    const { code, output } = vik(['doctor']);
    assert.equal(code, 0, output);
    vik(['config'], ['1', 'Outra loja', '']);
    assert.equal(project.config().name, 'Outra loja');
    assert.deepEqual(webhook.types(), ['test']);
  }));
