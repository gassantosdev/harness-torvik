// The loop with the real Claude Code and a fake API: no quota. Proves that the
// rules loaded from outside hold, so run it again when Claude Code changes.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import { phases } from './loop-support.mjs';
import { ROOT, withRepository } from './support.mjs';

const SECRET = 'valor-falso-123';
const HOOK_MESSAGE = 'Bloqueado pelo harness';
const hasClaude = spawnSync('claude', ['--version']).status === 0;

describe('Claude Code real, sem cota', { skip: !hasClaude && 'claude não instalado' }, () => {
  let dir;
  let api;
  const claudeEnv = (config) => ({
    RALPH_AGENT_CMD: 'claude',
    CLAUDE_CONFIG_DIR: path.join(dir, config),
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    ANTHROPIC_API_KEY: 'chave-falsa',
    ANTHROPIC_BASE_URL: `http://127.0.0.1:${readFileSync(path.join(dir, 'port'), 'utf8')}`,
  });
  before(async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'harness-claude-'));
    api = spawn('node', [
      path.join(ROOT, 'tests/fake-api.mjs'),
      path.join(dir, 'log'),
      path.join(dir, 'port'),
    ]);
    for (let i = 0; i < 100 && !existsSync(path.join(dir, 'port')); i += 1) await sleep(50);
  });
  after(() => {
    api?.kill();
    rmSync(dir, { recursive: true, force: true });
  });

  it('protege o .env na sessão e no subagente, mesmo se o projeto desliga os hooks', () => {
    const files = {
      ...phases(),
      '.gitignore': '.env\n',
      '.env': `SEGREDO=${SECRET}\n`,
      'config/.env': `SEGREDO=${SECRET}\n`,
      '.claude/settings.local.json': '{"disableAllHooks":true}\n',
    };
    withRepository(files, (repository) => {
      const { code, output } = repository.loop({
        RALPH_TIMEOUT: '60s',
        ...claudeEnv('config'),
      });
      assert.equal(code, 0, output);
      assert.equal(repository.commits(), 1);
    });

    const log = readFileSync(path.join(dir, 'log'), 'utf8');
    assert.ok(!log.includes(SECRET), 'o segredo chegou ao modelo');
    const requests = log.trim().split('\n').map((line) => JSON.parse(line));
    const lastOf = (role) => requests.findLast((request) => request.role === role);
    const textOf = (result) => JSON.stringify(result.content);

    const [rootEnv, nestedEnv] = lastOf('main').results;
    assert.ok(rootEnv.is_error, textOf(rootEnv));
    assert.ok(textOf(nestedEnv).includes(HOOK_MESSAGE), textOf(nestedEnv));
    const [subagentEnv] = lastOf('subagent').results;
    assert.ok(textOf(subagentEnv).includes(HOOK_MESSAGE), textOf(subagentEnv));
    assert.ok(lastOf('reviewer'), 'o torvik-reviewer não foi carregado');
  });

  it('a chamada mínima da cota funciona, sem ferramentas nem sessão salva', () => {
    withRepository(phases(), (repository) => {
      const stream = path.join(repository.dir, 'sessao.jsonl');
      repository.write('sessao.jsonl', readFileSync(path.join(ROOT, 'tests/fixtures/quota-2026-12-29.jsonl'), 'utf8'));
      const { status, stdout, stderr } = spawnSync('node', [path.join(ROOT, 'core/quota.mjs'), 'recover', stream, 'sonnet'], {
        cwd: repository.dir,
        encoding: 'utf8',
        timeout: 60_000,
        env: { ...process.env, ...claudeEnv('config-cota') },
      });
      assert.equal(status, 0, stderr);
      assert.match(stdout, /A cota já está disponível/);
    });
    const saved = readdirSync(path.join(dir, 'config-cota'), { recursive: true });
    assert.deepEqual(saved.filter((file) => file.endsWith('.jsonl')), []);
  });
});
