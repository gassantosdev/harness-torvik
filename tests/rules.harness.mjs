import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { phases } from './loop-support.mjs';
import { ROOT, withRepository } from './support.mjs';

describe('regras de fora do projeto', () => {
  it('o loop entrega prompt, regras e agentes da instalação', () =>
    withRepository(phases(), (repository) => {
      const { code, output } = repository.loop();
      assert.equal(code, 0, output);
      const args = repository.agentArgs();
      const valueOf = (flag) => args[args.indexOf(flag) + 1];

      const [start, end] = readFileSync(path.join(ROOT, 'claude/prompts/implement-phase.md'), 'utf8')
        .trim()
        .split('__PRESET__');
      assert.ok(valueOf('-p').startsWith(start) && valueOf('-p').includes(end));
      assert.deepEqual(Object.keys(JSON.parse(valueOf('--agents'))), [
        'torvik-reviewer',
        'torvik-test-runner',
      ]);

      const settings = JSON.parse(valueOf('--settings'));
      assert.equal(settings.disableAllHooks, false);
      assert.ok(settings.permissions.deny.includes('Read(./.env)'));
      const commands = Object.values(settings.hooks).flatMap((entries) =>
        entries.flatMap(({ hooks }) => hooks.map(({ command }) => command)),
      );
      assert.equal(commands.length, 3);
      for (const command of commands) {
        const file = command.match(/^node "(.+)"$/)?.[1];
        assert.ok(file && path.isAbsolute(file) && existsSync(file), command);
      }
    }));
});
