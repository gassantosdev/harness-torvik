// The choice of the agent and what is only of Antigravity CLI, with a fake `agy`.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { parseConfig, toEnvironment } from '../core/config.mjs';
import { openDatabase } from '../core/database.mjs';
import { AgyStream } from '../core/providers/agy-stream.mjs';
import { agy } from '../core/providers/agy.mjs';
import { phases } from './loop-support.mjs';
import { CONFIG, createRepository, ROOT, withRepository } from './support.mjs';

const AGY = { RALPH_PROVIDER: 'agy', RALPH_AGENT_CMD: path.join(ROOT, 'tests/fake-agy.mjs') };
const DOC = '.harness/phases.md';

describe('escolha do agente', () => {
  const chosen = (changes, env = {}) => {
    const result = toEnvironment(parseConfig(JSON.stringify({ ...CONFIG, ...changes })), env);
    return ['PROVIDER', 'MODEL', 'EFFORT', 'REVIEW_MODEL', 'REVIEW_EFFORT'].map((name) => result[`RALPH_${name}`]).join(' ').trim();
  };
  const NEON = 'agy gemini-4-neon medium gemini-4-neon xhigh';

  it('sem provider, tudo continua como antes', () => assert.equal(chosen({}), 'claude sonnet  opus'));
  it('os modelos do Claude nunca chegam ao agy', () => {
    assert.equal(chosen({ models: { implement: 'opus', review: 'sonnet' } }, { RALPH_PROVIDER: 'agy' }), NEON);
    assert.equal(chosen({ provider: 'agy' }), NEON);
    assert.throws(() => chosen({}, { RALPH_PROVIDER: 'agy', RALPH_MODEL: 'opus' }), /"opus" não existe no Antigravity CLI.*RALPH_MODEL/);
    assert.throws(() => chosen({ provider: 'agy', providers: { agy: { review: { model: 'sonnet' } } } }), /providers\.agy\.review\.model/);
  });
  it('a variável vence o bloco do agente, que vence o padrão', () => {
    const providers = { agy: { implement: { model: 'gemini-x', effort: 'low' } } };
    assert.equal(chosen({ providers }, { RALPH_PROVIDER: 'agy' }), 'agy gemini-x low gemini-4-neon xhigh');
    assert.equal(chosen({ providers }, { RALPH_PROVIDER: 'agy', RALPH_MODEL: 'gemini-y' }), 'agy gemini-y  gemini-4-neon xhigh');
    assert.equal(chosen({ providers }, { RALPH_PROVIDER: 'agy', RALPH_EFFORT: 'max' }), 'agy gemini-x max gemini-4-neon xhigh');
    assert.equal(chosen({ providers: { claude: { review: { effort: 'high' } } } }), 'claude sonnet  opus high');
  });
  it('nome e esforço errados são recusados', () => {
    assert.throws(() => chosen({ provider: 'gemini' }), /provider: use claude ou agy/);
    assert.throws(() => chosen({ providers: { agy: { review: { effort: 'muito' } } } }), /effort/);
    assert.throws(() => chosen({}, { RALPH_PROVIDER: 'gemini' }), /gemini/);
  });
});

describe('sessão do agy', () => {
  const rules = { settings: { permissions: { allow: ['Bash(npm test)', 'WebFetch(domain:react.dev)'], deny: ['Bash(npm audit*--force*)'] } }, agents: { 'torvik-reviewer': { prompt: 'REVISOR' } } };
  const open = (role) => agy.session({ role, prompt: 'PEDIDO', model: 'm', effort: 'high', allowed: ['npm install'], rules });
  const valueOf = (args, name) => args[args.indexOf(name) + 1];

  it('a pasta do hook fica fora do projeto, com nome aleatório, e some no fim', () => {
    const data = mkdtempSync(path.join(tmpdir(), 'harness-agy-'));
    const before = process.env.XDG_DATA_HOME;
    process.env.XDG_DATA_HOME = data;
    try {
      const sessions = [open('implement'), open('implement')];
      const names = sessions.map(({ args }) => {
        const folder = valueOf(args, '--add-dir');
        assert.ok(folder.startsWith(path.join(data, 'torvik/sessions/')), folder);
        return Object.keys(JSON.parse(readFileSync(path.join(folder, '.agents/hooks.json'), 'utf8')))[0];
      });
      assert.notEqual(names[0], names[1]);
      for (const { close } of sessions) close();
      assert.deepEqual(readdirSync(path.join(data, 'torvik/sessions')), []);
    } finally {
      if (before === undefined) delete process.env.XDG_DATA_HOME;
      else process.env.XDG_DATA_HOME = before;
      rmSync(data, { recursive: true, force: true });
    }
  });
  it('cada papel tem o seu modo, e o revisor leva as instruções no pedido', () => {
    const [implement, review] = ['implement', 'review'].map((role) => {
      const session = open(role);
      session.close();
      return session;
    });
    assert.deepEqual([implement, review].map(({ args }) => valueOf(args, '--mode')), ['accept-edits', 'plan']);
    assert.ok(implement.args.includes('--no-server') && valueOf(implement.args, '--effort') === 'high');
    assert.match(implement.args.at(-1), /^PEDIDO[\s\S]*CLAUDE\.md/);
    assert.match(review.args.at(-1), /^REVISOR[\s\S]*PEDIDO$/);
    const { permissions } = JSON.parse(valueOf(implement.args, '--settings'));
    for (const rule of ['command(npm test)', 'command(npm install)', 'read_url(react.dev)']) assert.ok(permissions.allow.includes(rule), rule);
    assert.ok(permissions.deny.includes('mcp(*)'));
  });
});

describe('stream do agy', () => {
  const readAll = (...events) => {
    const stream = new AgyStream();
    return { stream, events: events.flatMap((event) => stream.read(JSON.stringify(event))) };
  };
  const init = { event: 'init', conversation_id: 'a' };
  const step = (fields) => ({ event: 'step_update', step_update: { conversation_id: 'a', step_index: 1, state: 'ACTIVE', ...fields } });
  const result = (fields) => ({ event: 'result', result: { status: 'SUCCESS', ...fields } });
  const contentOf = ({ message }) => message.content[0];

  it('junta o marcador que veio em pedaços', () => {
    const say = (text_delta, state) => step({ step_type: 'agent_response', text_delta, ...(state && { state }) });
    const { events, stream } = readAll(init, say('RALPH-TA'), say('SK 1.1 DONE\nfi'), say('m', 'DONE'), result({ response: 'x' }));
    assert.deepEqual(events.map((event) => contentOf(event).text), ['RALPH-TASK 1.1 DONE\n', 'fim']);
    assert.equal(stream.end('').result, 'RALPH-TASK 1.1 DONE\nfim');
  });
  it('ferramentas com os nomes que o painel conhece, e as do subagente marcadas', () => {
    const tool = (tool_name, parameters, conversation_id = 'a') => step({ conversation_id, step_type: 'tool', tool_name, tool_info: { parameters } });
    const { events } = readAll(init, tool('run_command', { CommandLine: 'npm test' }), tool('edit_file', { Path: 'a.ts' }, 'b'));
    assert.deepEqual(events.map(contentOf), [
      { type: 'tool_use', name: 'Bash', input: { command: 'npm test' } },
      { type: 'tool_use', name: 'Edit', input: { file_path: 'a.ts' } },
    ]);
    assert.deepEqual(events.map((event) => event.parent_tool_use_id), [null, 'b']);
  });
  it('o relatório não leva caminho desta máquina', () => {
    const { stream } = readAll(init, result({ response: 'Criei [soma.ts](file:///home/x/soma.ts) e [`b.ts`](file:///home/x/b.ts#L1).' }));
    assert.equal(stream.end('').result, 'Criei `soma.ts` e `b.ts`.');
  });
  it('resposta vazia, erro e falta de cota são falhas; sessão morta não tem resultado', () => {
    const silent = readAll(init, result({ response: '' })).stream;
    assert.ok(silent.isCut && silent.end('sem permissão').is_error);
    const failed = readAll(init, result({ status: 'ERROR', error: 'caiu' })).stream;
    assert.deepEqual([failed.isCut, failed.end('').is_error, failed.end('').result], [false, true, 'caiu']);
    assert.equal(failed.end('x\nAGY_ERROR: {"error_code":429}').api_error_status, 429);
    assert.equal(readAll(init).stream.end(''), null);
  });
});

describe('hook do agy', () => {
  const ask = (input, env = {}) => {
    const { status, stdout } = spawnSync(process.execPath, [path.join(ROOT, 'agy/hooks/guard.mjs')], {
      input: typeof input === 'string' ? input : JSON.stringify(input),
      encoding: 'utf8',
      env: { ...process.env, RALPH_LOOP: '1', TORVIK_PROJECT_DIR: ROOT, TORVIK_ALLOWED: '["npm test","npm audit"]', TORVIK_DENIED: '["npm audit*--force*"]', ...env },
    });
    assert.equal(status, 0, 'com outra saída, o agy libera a chamada');
    return JSON.parse(stdout).decision ?? 'segue';
  };
  const call = (name, args) => ({ hookEventName: 'PreToolUse', toolCall: { name, args } });
  const command = (CommandLine) => call('run_command', { CommandLine });

  for (const [expected, name, input, env] of [
    ['segue', 'checagem', command('npm test -- a.test.ts 2>&1')],
    ['segue', 'leitura', command('git grep --untracked -n "a|b" && cat README.md')],
    ['segue', 'arquivo do projeto', call('write_file', { Path: path.join(ROOT, 'src/a.ts') })],
    ['deny', 'comando fora da lista', command('whoami')],
    ['deny', 'comando fora da lista, escondido', command('npm test & whoami')],
    ['deny', 'comando dentro de outro', command('cat "$(whoami)"')],
    ['deny', 'proibido pelas permissões', command('npm audit fix --force')],
    ['deny', 'busca que lê o .env', command('grep -rn SEGREDO .')],
    ['deny', '.env', call('read_file', { Path: path.join(ROOT, 'config/.env') })],
    ['deny', 'arquivo fora do projeto', command('cat /etc/passwd')],
    ['deny', 'pasta do agente', call('write_file', { Path: path.join(ROOT, '.agents/hooks.json') })],
    ['deny', 'GEMINI.md por comando', command('npm test > GEMINI.md')],
    ['deny', 'escrita do revisor', call('edit_file', { Path: path.join(ROOT, 'src/a.ts') }), { TORVIK_ROLE: 'review' }],
    ['deny', 'ferramenta desconhecida', call('ferramenta_nova', {})],
    ['deny', 'entrada quebrada', 'x'],
    ['deny', 'ambiente quebrado', command('npm test'), { TORVIK_ALLOWED: '' }],
  ])
    it(`${expected}: ${name}`, () => assert.equal(ask(input, env), expected));

  it('segura o agente uma vez quando a checagem falha', () =>
    withRepository({}, (repository) => {
      repository.write('a.ts', '');
      const env = { TORVIK_PROJECT_DIR: repository.dir, RALPH_CHECKS: '[{"run":"false","paths":[]}]' };
      assert.equal(ask({ hookEventName: 'Stop' }, env), 'continue');
      assert.equal(ask({ hookEventName: 'Stop', continuationActive: true }, env), 'segue');
    }));
});

describe('o loop com o agy', () => {
  const callsOf = (repository) => readFileSync(`${repository.env().FAKE_RUNS}.agy`, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  const rows = (repository, sql) => {
    const db = openDatabase(repository.database);
    try {
      return db.prepare(sql).all().map((row) => Object.values(row));
    } finally {
      db.close();
    }
  };

  it('entrega a fase, guarda os tokens e avisa que o teto de custo não vale', () =>
    withRepository(phases(), (repository) => {
      const { code, output } = repository.loop({ ...AGY, RALPH_MAX_COST: '5' });
      assert.equal(code, 0, output);
      assert.match(output, /não informa o custo/);
      assert.match(output, /usaram 2\.468 tokens/);
      assert.deepEqual(rows(repository, "SELECT provider, tokens, cost_usd FROM steps WHERE kind <> 'check'"), [['agy', 1234, null], ['agy', 1234, null]]);
      assert.deepEqual(rows(repository, 'SELECT status FROM tasks'), [['done']]);
      assert.match(repository.git('config', 'branch.feat/phases.description'), /Antigravity CLI/);
    }));
  it('continua a conversa que acabou em silêncio', () =>
    withRepository(phases(), (repository) => {
      const { code, output } = repository.loop({ ...AGY, FAKE_AGY: 'silent' });
      assert.equal(code, 0, output);
      const calls = callsOf(repository);
      assert.equal(calls.length, 3);
      assert.equal(calls[1][calls[1].indexOf('--conversation') + 1], 'conversa-1');
    }));
  it('sem cota, confirma e repete só a etapa', () =>
    withRepository(phases(), (repository) => {
      const { code, output } = repository.loop({ ...AGY, FAKE_AGY: 'limit', RALPH_MAX_ATTEMPTS: '1' });
      assert.equal(code, 0, output);
      assert.match(output, /A cota já está disponível[\s\S]*continuando a etapa interrompida/);
    }));
  it('continua uma fase do outro agente, com aviso', () =>
    withRepository(phases(), (repository) => {
      assert.equal(repository.loop({ ...AGY, FAKE_AGY: 'broken', RALPH_MAX_ATTEMPTS: '1' }).code, 1);
      const { code, output } = repository.loop({ FAKE_MODE: 'fix-build' });
      assert.equal(code, 0, output);
      assert.match(output, /começou com agy e continua com claude/);
    }));
});

describe('uso guardado da cota', () => {
  const before = (repository, provider) => {
    const until = Date.now() + 1000;
    repository.write('.ralph/limits.json', JSON.stringify({ utilization: 0.99, until, provider: 'claude' }));
    return repository.node(['core/quota.mjs', 'before'], { RALPH_PROVIDER: provider }).output;
  };
  it('o de um agente não faz o outro esperar', () =>
    withRepository(phases(), (repository) => {
      assert.match(before(repository, 'claude'), /esperando antes da próxima etapa/);
      assert.equal(before(repository, 'agy'), '');
    }));
});

describe('--provider e menu', () => {
  it('recusa nome errado e opção sem nome', () =>
    withRepository(phases(), (repository) => {
      assert.match(repository.vik(['run', '--provider', 'gemini', DOC]).output, /gemini/);
      assert.match(repository.vik(['run', DOC, '--provider']).output, /Informe o agente/);
    }));
  it('vence o terminal e fica guardado para a nova tentativa', () => {
    const repository = createRepository(phases());
    try {
      const { code, output } = repository.vik(['run', '--provider=agy', DOC], { ...AGY, RALPH_PROVIDER: 'claude' });
      assert.equal(code, 0, output);
      assert.equal(JSON.parse(repository.read('.ralph/options.json')).env.RALPH_PROVIDER, 'agy');
    } finally {
      repository.vik(['stop']);
      repository.remove();
    }
  });
  it('o doctor confere o agente escolhido', () =>
    withRepository(phases(), (repository) => {
      repository.write('torvik.config.json', JSON.stringify({ ...CONFIG, limits: { maxCostUsd: 5 } }));
      const env = { RALPH_AGENT_CMD: AGY.RALPH_AGENT_CMD };
      const { output } = repository.vik(['doctor', '--provider', 'agy'], env);
      assert.match(output, /não informa o custo/);
      assert.doesNotMatch(output, /Claude Code/);
      assert.match(repository.vik(['doctor'], env).output, /Claude Code/);
    }));
  it('no menu, trocar o agente troca os modelos sugeridos', () =>
    withRepository(phases(), (repository) => {
      const output = repository.menu([DOC, 'a', 'agy', 's', '', '', '', '', '', '', '', '1', 'n', ''].join('\n')).output;
      assert.match(output, /Agente reserva +s/);
      assert.match(output, /Modelo que implementa \[gemini-4-neon\]/);
      assert.ok(!existsSync(path.join(repository.dir, '.ralph/options.json')));
    }));
});
