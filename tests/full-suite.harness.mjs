import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

import { runHook } from './support.mjs';

const BLOCKED = 2;
const ALLOWED = 0;
const root = mkdtempSync(path.join(tmpdir(), 'harness-test-suite-'));
mkdirSync(path.join(root, 'e2e/blog'), { recursive: true });
writeFileSync(path.join(root, 'package.json'), JSON.stringify({ scripts: { 'test:e2e': 'playwright test' } }));
after(() => rmSync(root, { recursive: true, force: true }));

const statusOf = (command, checks, env = {}) =>
  runHook('pre-tool-use.mjs', { tool_name: 'Bash', tool_input: { command } }, {
    CLAUDE_PROJECT_DIR: root,
    RALPH_LOOP: '1',
    RALPH_FINAL_CHECKS: JSON.stringify(checks),
    ...env,
  }).status;

function check(checks, cases) {
  for (const [command, expected] of cases)
    it(`${expected === BLOCKED ? 'bloqueia' : 'permite'}: ${command}`, () => assert.equal(statusOf(command, checks), expected));
}

describe('suíte inteira da checagem final', () => {
  check(['npm run test:e2e'], [
    ['npm run test:e2e', BLOCKED],
    ['npm run test:e2e 2>&1 | tail -60', BLOCKED],
    ['npm run test:e2e > saida.txt', BLOCKED],
    ['npm run test:e2e -- --reporter=dot', BLOCKED],
    ['npm run test:e2e -- --reporter dot --workers 1', BLOCKED],
    ['npm run test:e2e -- --project=celular', BLOCKED],
    ['npm run test:e2e -- e2e', BLOCKED],
    ['npm run test:e2e -- ./e2e/', BLOCKED],
    ['CI=1 timeout 300 npm run test:e2e', BLOCKED],
    ['npm run build && npm run test:e2e', BLOCKED],
    ['npx playwright test', BLOCKED],
    ['npx --no-install playwright test --workers=2', BLOCKED],
    ['npm run test:e2e -- e2e/blog.e2e-spec.ts', ALLOWED],
    ['npm run test:e2e -- e2e/blog', ALLOWED],
    ['npm run test:e2e -- hero-3d --project=celular', ALLOWED],
    ['npm run test:e2e -- --last-failed', ALLOWED],
    ['npx playwright test header -g "menu abre"', ALLOWED],
    ['npx playwright test --list', ALLOWED],
    ['npx playwright --version', ALLOWED],
    ['grep -rn "npm run test:e2e" README.md', ALLOWED],
    ['npm test', ALLOWED],
  ]);
  check(['npx prisma migrate deploy && npm run test:e2e'], [
    ['npm run test:e2e', BLOCKED],
    ['npx prisma generate', ALLOWED],
  ]);
  check([], [['npm run test:e2e', ALLOWED]]);

  it('fora do loop, o usuário roda o que quiser', () =>
    assert.equal(statusOf('npm run test:e2e', ['npm run test:e2e'], { RALPH_LOOP: '' }), ALLOWED));
});
