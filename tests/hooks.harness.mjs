import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { describe, it } from 'node:test';

import { createRepository, ROOT, runHook } from './support.mjs';

const BLOCKED = 2;
const ALLOWED = 0;
const LOOP = {
  RALPH_LOOP: '1',
  RALPH_DEPS: 'next@16,react@19,vitest',
  RALPH_DEPS_REMOVE: 'lenis',
  RALPH_PHASES_DOC: '.harness/specs/fases-x.md',
};

const bash = (command, env) =>
  runHook('pre-tool-use.mjs', { tool_name: 'Bash', tool_input: { command } }, env).status;
const file = (tool, filePath, env) =>
  runHook('pre-tool-use.mjs', { tool_name: tool, tool_input: { file_path: filePath } }, env).status;

/** [command, expected exit code] */
function checkCommands(cases, env) {
  for (const [command, expected] of cases)
    it(`${expected === BLOCKED ? 'bloqueia' : 'permite'}: ${command}`, () =>
      assert.equal(bash(command, env), expected));
}

describe('comandos, sempre', () => {
  checkCommands([
    ['supabase db push', BLOCKED],
    ['npx supabase db reset --linked', BLOCKED],
    ['npm run db:push', BLOCKED],
    ['npx sanity dataset delete production', BLOCKED],
    ['npm run sanity -- deploy', BLOCKED],
    ['npx prisma migrate reset --force', BLOCKED],
    ['prisma db push --accept-data-loss', BLOCKED],
    ['docker compose down -v', BLOCKED],
    ['docker compose config', BLOCKED],
    ['npx prisma db execute --stdin <<< "DROP TABLE users"', BLOCKED],
    ['docker compose down', ALLOWED],
    ['npx prisma migrate dev --name x', ALLOWED],
    ['rm -rf dist', ALLOWED],
    ['vercel --prod', BLOCKED],
    ['npx vercel env pull', BLOCKED],
    ['git push --force origin feat/x', BLOCKED],
    ['git push origin main', BLOCKED],
    ['cd app && git reset --hard HEAD~1', BLOCKED],
    ['rm -rf app', BLOCKED],
    ['cat .env.local', BLOCKED],
    ['gh pr merge 3', BLOCKED],
    ['npm run db:migration:new -- add_column', ALLOWED],
    ['grep -rn createClient lib/sanity lib/supabase', ALLOWED],
    ['cat vercel.json', ALLOWED],
    ['rm -rf .next', ALLOWED],
    ['cat .env.example', ALLOWED],
    ['git push origin feat/x', ALLOWED],
    ['npm install lodash', ALLOWED],
    ['git add -f .harness/run', BLOCKED],
    ['git add .claude/guideline.md', BLOCKED],
    ['git add app/page.tsx', ALLOWED],
  ]);
});

describe('comandos, no loop', () => {
  checkCommands(
    [
      ['npm install next@16.5.3 react@19', ALLOWED],
      ['npm install next@^16', ALLOWED],
      ['npm install -D vitest', ALLOWED],
      ['npm install', ALLOWED],
      ['npm install next@17', BLOCKED],
      ['npm install next@latest', BLOCKED],
      ['npm install next', BLOCKED],
      ['npm install lodash', BLOCKED],
      ['npm install next@16 --legacy-peer-deps', BLOCKED],
      ['npm install next@16 --force', BLOCKED],
      ['npm uninstall lenis', ALLOWED],
      ['npm uninstall zod', BLOCKED],
      ['git commit -m x', BLOCKED],
      ['sed -i s/a/b/ .harness/design/README.md', BLOCKED],
      ['rm -r .agents', BLOCKED],
      ['echo x > GEMINI.md', BLOCKED],
      ['cp a.ts src/my_agent/a.ts', ALLOWED],
    ],
    LOOP,
  );
});

describe('arquivos', () => {
  const cases = [
    ['Read', '.env.local', {}, BLOCKED],
    ['Read', '.env.example', {}, ALLOWED],
    ['Edit', '.harness/design/README.md', LOOP, BLOCKED],
    ['Edit', '.harness/specs/fases-x.md', LOOP, BLOCKED],
    ['Edit', '.harness/ralph-deps.mjs', LOOP, BLOCKED],
    ['Edit', '.agents/hooks.json', LOOP, BLOCKED],
    ['Edit', '_agent/rules/x.md', LOOP, BLOCKED],
    ['Edit', 'GEMINI.md', LOOP, BLOCKED],
    ['Edit', 'src/my_agent/index.ts', LOOP, ALLOWED],
    ['Read', '.harness/design/README.md', LOOP, ALLOWED],
    ['Edit', 'app/page.tsx', LOOP, ALLOWED],
    ['Edit', '.harness/design/README.md', {}, ALLOWED],
  ];
  for (const [tool, target, env, expected] of cases)
    it(`${expected === BLOCKED ? 'bloqueia' : 'permite'}: ${tool} ${target}${env.RALPH_LOOP ? ' no loop' : ''}`, () =>
      assert.equal(file(tool, target, env), expected));

  it('bloqueia quando não consegue ler a chamada', () => {
    const result = spawnSync('node', [path.join(ROOT, 'claude/hooks/pre-tool-use.mjs')], { input: 'x' });
    assert.equal(result.status, BLOCKED);
  });
});

describe('Stop', () => {
  /** Runs the hook twice, as when the agent insists on stopping. */
  function stopTwice(checks, hasChange = true) {
    const repository = createRepository({});
    try {
      if (hasChange) repository.write('src/users/create-user.use-case.ts', '');
      const dir = repository.git('rev-parse', '--show-toplevel').trim();
      const env = { CLAUDE_PROJECT_DIR: dir, ...(checks && { RALPH_CHECKS: JSON.stringify(checks.map((run) => ({ run, paths: [] }))) }) };
      return [false, true].map((held) => runHook('stop.mjs', { stop_hook_active: held }, env));
    } finally {
      repository.remove();
    }
  }
  const codesOf = (results) => results.map(({ status }) => status);

  it('com checagens falhando, segura o agente só na primeira vez e mostra todas', () => {
    const results = stopTwice(['echo motivo-a; false', 'true', 'false | cat']);
    assert.deepEqual(codesOf(results), [2, 0]);
    assert.match(results[0].stderr, /motivo-a[\s\S]*false \| cat falhou/);
  });
  it('com tudo passando, não segura', () => assert.deepEqual(codesOf(stopTwice(['true'])), [0, 0]));
  it('sem mudança ou sem checagens, não segura', () => {
    assert.deepEqual(codesOf(stopTwice(['false'], false)), [0, 0]);
    assert.deepEqual(codesOf(stopTwice(null)), [0, 0]);
  });
});
