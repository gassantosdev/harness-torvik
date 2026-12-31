// The address and the key of the webhook: one file, for every project of the machine.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { phases } from './loop-support.mjs';
import { until } from './menu-support.mjs';
import { createProject, manifest, withProject } from './project-support.mjs';
import { CONFIG, ROOT, withRepository } from './support.mjs';
import { openWebhook } from './webhook-support.mjs';

const NEXT = { 'package.json': manifest({ lint: 'eslint .' }, { next: '^16' }) };
const CONFIGURED = { ...NEXT, 'torvik.config.json': JSON.stringify(CONFIG) };
const ON = { RALPH_NOTIFY_CMD: undefined };
const OFFLINE = 'http://127.0.0.1:9/';
const KEY = 'chave-secreta';
const SHARED = /todos os projetos desta máquina/;
/** Name, architecture, personal data, confirmation, and yes to the notifications. */
const INIT = ['', '', 'n', '', 's'];
/** Discord, the channel, every notification, it arrived. */
const DISCORD = ['1', '123456789012345678', '1', 's'];

const fileOf = ({ home }) => path.join(home, '.config/torvik/.env');
const settings = (project) => readFileSync(fileOf(project), 'utf8');
function writeSettings(project, text, mode = 0o600) {
  mkdirSync(path.dirname(fileOf(project)), { recursive: true });
  writeFileSync(fileOf(project), text);
  chmodSync(fileOf(project), mode);
}
const modeOf = (project) => statSync(fileOf(project)).mode & 0o777;
const optionOf = (project) => project.vik(['config'], ['']).output.match(/(\d+)\) Webhook/)[1];
const configure = (project, ...answers) => project.vik(['config'], [optionOf(project), ...answers, ''], ON);

describe('de onde vêm o endereço e a chave', () => {
  const writeMachine = (repository, text) => {
    const folder = path.join(repository.dir, '../config/torvik');
    mkdirSync(folder, { recursive: true });
    writeFileSync(path.join(folder, '.env'), text);
  };
  const ignored = { ...phases(), '.gitignore': '.env*\n' };

  it('o do Torvik vale, e o do projeto não', async () => {
    const [torvik, project] = [await openWebhook(), await openWebhook()];
    withRepository(ignored, (repository) => {
      writeMachine(repository, `RALPH_WEBHOOK_URL="${torvik.url}"\nRALPH_WEBHOOK_KEY=${KEY}\n`);
      for (const name of ['.env.local', '.env']) repository.write(name, `RALPH_WEBHOOK_URL=${project.url}\nRALPH_WEBHOOK_KEY=outra\n`);
      const { code, output } = repository.loop(ON);
      assert.equal(code, 0, output);
      assert.deepEqual(torvik.received().map(({ key, body }) => [key, body.type]), [[KEY, 'run.started'], [KEY, 'run.completed']]);
      assert.deepEqual(project.received(), []);
      assert.ok(!output.includes(KEY), output);
    });
  });

  it('só com o do projeto, vale como não configurado', async () => {
    const project = await openWebhook();
    withRepository(ignored, (repository) => {
      for (const name of ['.env.local', '.env']) repository.write(name, `RALPH_WEBHOOK_URL=${project.url}\n`);
      assert.match(repository.loop(ON).output, /sem notificação: .*`tvk config`/);
      assert.deepEqual(project.received(), []);
    });
  });

  it('a variável do terminal vence, só naquela execução', async () => {
    const [torvik, terminal] = [await openWebhook(), await openWebhook()];
    withRepository(ignored, (repository) => {
      writeMachine(repository, `RALPH_WEBHOOK_URL=${torvik.url}\n`);
      repository.loop(terminal.env);
      assert.deepEqual([torvik.types(), terminal.types()], [[], ['run.started', 'run.completed']]);
    });
  });
});

describe('tvk init', () => {
  it('sem configuração: pede os dois, grava e testa no endereço informado', async () => {
    const webhook = await openWebhook();
    withProject(NEXT, (project) => {
      const { code, output } = project.vik(['init'], [...INIT, webhook.url, KEY, ...DISCORD], ON);
      assert.equal(code, 0, output);
      assert.match(output, /Cadastrado: Discord …5678/);
      assert.ok(output.search(SHARED) < output.indexOf('Endereço do webhook'), output);
      assert.equal(settings(project), `RALPH_WEBHOOK_URL=${webhook.url}\nRALPH_WEBHOOK_KEY=${KEY}\n`);
      assert.equal(modeOf(project), 0o600);
      assert.deepEqual(webhook.received().map(({ key, body }) => [key, body.type]), [[KEY, 'test'], [KEY, 'harness.configured']]);
      assert.ok(!output.includes(KEY), output);
      assert.doesNotMatch(project.read('torvik.config.json'), /127\.0\.0\.1|chave-secreta/);
    });
  });

  it('com configuração: mostra o endereço, e Enter deixa o arquivo idêntico', async () => {
    const webhook = await openWebhook();
    withProject(NEXT, (project) => {
      const before = `# meu\n\nexport RALPH_WEBHOOK_URL='${webhook.url}'\nOUTRA=1\nRALPH_WEBHOOK_KEY="${KEY}"`;
      writeSettings(project, before);
      const { output } = project.vik(['init'], [...INIT, '', '', ...DISCORD], ON);
      assert.ok(output.includes(`[${webhook.url}]`), output);
      assert.match(output, /já configurada/);
      assert.ok(!output.includes(KEY), output);
      assert.equal(settings(project), before);
      assert.equal(webhook.received()[0].key, KEY);
    });
  });

  it('sem querer avisos, não pede nem grava', () =>
    withProject(NEXT, (project) => {
      const { output } = project.vik(['init'], [...INIT.slice(0, -1), 'n'], ON);
      assert.doesNotMatch(output, /Endereço do webhook/);
      assert.ok(!existsSync(fileOf(project)));
    }));

  it('desistir na chave não grava o endereço, e o projeto continua configurado', () =>
    withProject(NEXT, (project) => {
      const { code, output } = project.vik(['init'], [...INIT, OFFLINE], ON);
      assert.equal(code, 0, output);
      assert.ok(!existsSync(fileOf(project)));
      assert.ok(project.has('torvik.config.json'));
    }));
});

describe('tvk config', () => {
  it('grava no arquivo do Torvik, e o próximo envio de outro projeto já usa', async () => {
    const webhook = await openWebhook();
    withProject(CONFIGURED, (project) => {
      writeSettings(project, `RALPH_WEBHOOK_URL=${OFFLINE}\nRALPH_WEBHOOK_KEY=antiga\n`);
      const before = project.read('torvik.config.json');
      const { code, output } = configure(project, webhook.url, KEY);
      assert.equal(code, 0, output);
      assert.ok(output.search(SHARED) < output.indexOf('Endereço do webhook'), output);
      assert.equal(project.read('torvik.config.json'), before);
      assert.ok(!output.includes(KEY) && !output.includes('antiga'), output);

      const other = createProject({ ...NEXT, 'torvik.config.json': JSON.stringify({ ...CONFIG, projectId: 'outro' }) });
      try {
        // The same machine: the same home.
        const { output: added } = other.vik(['notify'], ['2', ...DISCORD, '1'], { ...ON, HOME: project.home });
        assert.match(added, /Cadastrado/);
        assert.doesNotMatch(added, /Endereço do webhook|Chave do webhook/);
        assert.deepEqual(webhook.received().map(({ key }) => key), [KEY]);
      } finally {
        other.remove();
      }
    });
  });

  it('um endereço novo troca só o endereço, e as outras linhas continuam', () =>
    withProject(CONFIGURED, (project) => {
      writeSettings(project, `# meu\n\nOUTRA=a=b\nRALPH_WEBHOOK_URL=${OFFLINE}\n\nRALPH_WEBHOOK_KEY="${KEY}"\nFIM=1`, 0o644);
      configure(project, 'https://n8n.example.com/webhook/x', '');
      assert.equal(settings(project), `# meu\n\nOUTRA=a=b\nRALPH_WEBHOOK_URL=https://n8n.example.com/webhook/x\n\nRALPH_WEBHOOK_KEY="${KEY}"\nFIM=1`);
      assert.equal(modeOf(project), 0o600);
      assert.deepEqual(readdirSync(path.dirname(fileOf(project))), ['.env']);
    }));

  it('chave com caracteres especiais é gravada como foi digitada', () =>
    withProject(CONFIGURED, (project) => {
      writeSettings(project, 'RALPH_WEBHOOK_KEY=antiga\nFIM=1');
      configure(project, OFFLINE, "a$&$1$'b");
      assert.equal(settings(project), `RALPH_WEBHOOK_KEY=a$&$1$'b\nFIM=1\nRALPH_WEBHOOK_URL=${OFFLINE}\n`);
    }));

  it('endereço que não é http nem https: pergunta de novo, com o formato', () =>
    withProject(CONFIGURED, (project) => {
      const { output } = configure(project, 'n8n.example.com/x', 'ftp://n8n.example.com', '', OFFLINE, KEY);
      assert.equal(output.match(/Use um endereço completo, como https:\/\//g)?.length, 3, output);
      assert.match(settings(project), /^RALPH_WEBHOOK_URL=http:\/\/127\.0\.0\.1:9\/$/m);
    }));

  it('http fora desta máquina é aceito com aviso', () =>
    withProject(CONFIGURED, (project) => {
      const unprotected = /a chave trafega sem proteção/;
      assert.match(configure(project, 'http://n8n.example.com/x', KEY).output, unprotected);
      assert.match(settings(project), /http:\/\/n8n\.example\.com\/x/);
      for (const url of ['http://localhost:5679/x', 'https://n8n.example.com/x'])
        assert.doesNotMatch(configure(project, url, '').output, unprotected);
    }));

  it('com a variável no terminal, diz que ela vence nesta execução', () =>
    withProject(CONFIGURED, (project) => {
      const answers = [optionOf(project), OFFLINE, KEY, ''];
      const { output } = project.vik(['config'], answers, { ...ON, RALPH_WEBHOOK_KEY: 'do-terminal' });
      assert.match(output, /RALPH_WEBHOOK_KEY está definida no terminal/);
      assert.ok(!output.includes('do-terminal'), output);
    }));
});

const hasScript = spawnSync('script', ['--version']).status === 0;
describe('chave em um terminal de verdade', { skip: !hasScript && 'sem o comando script' }, () => {
  /** `tvk config` in a terminal, already at the question of the key. */
  async function openKeyQuestion(project) {
    const option = optionOf(project);
    const env = { ...process.env, ...ON, HOME: project.home, TERM: 'xterm' };
    for (const name of ['XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'RALPH_WEBHOOK_URL', 'RALPH_WEBHOOK_KEY']) delete env[name];
    const vik = path.join(ROOT, 'bin/torvik.mjs');
    const child = spawn('script', ['-qec', `"${process.execPath}" "${vik}" config`, '/dev/null'], { cwd: project.dir, env });
    const screen = { output: '', isClosed: false, type: (text) => child.stdin.write(text) };
    child.stdout.on('data', (data) => (screen.output += data));
    child.on('close', () => (screen.isClosed = true));
    screen.see = (text) => until(() => screen.output.includes(text), `"${text}" em:\n${screen.output}`);
    await screen.see('vazio termina');
    screen.type(`${option}\r`);
    await screen.see('Endereço do webhook');
    screen.type(`${OFFLINE}\r`);
    await screen.see('Chave do webhook');
    return screen;
  }
  async function withTerminal(check) {
    const project = createProject(CONFIGURED);
    try {
      await check(project);
    } finally {
      project.remove();
    }
  }

  it('a digitação não aparece, nem com a seta para cima depois', () =>
    withTerminal(async (project) => {
      const screen = await openKeyQuestion(project);
      screen.type(`${KEY}\r`);
      await screen.see('Gravado');
      screen.type('\x1b[A');
      screen.type('\x15\r');
      await until(() => screen.isClosed, 'fechar');
      assert.match(settings(project), new RegExp(`^RALPH_WEBHOOK_KEY=${KEY}$`, 'm'));
      assert.ok(!screen.output.includes(KEY), screen.output);
    }));

  it('Ctrl+C na chave deixa a configuração anterior inteira', () =>
    withTerminal(async (project) => {
      const before = 'RALPH_WEBHOOK_URL=https://antigo.example.com/x\nRALPH_WEBHOOK_KEY=antiga\n';
      writeSettings(project, before);
      const screen = await openKeyQuestion(project);
      screen.type('nova-pela-metade');
      screen.type('\x03');
      await until(() => screen.isClosed, 'fechar');
      assert.equal(settings(project), before);
      assert.ok(!screen.output.includes('nova-pela-metade'), screen.output);
    }));
});
