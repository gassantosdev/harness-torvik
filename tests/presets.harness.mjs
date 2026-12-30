// The same loop on a NestJS and on a Next.js project.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { findUnused } from '../core/deps.mjs';
import { check, phases, stopped } from './loop-support.mjs';
import { withRepository } from './support.mjs';

const manifest = (dependencies, devDependencies) =>
  JSON.stringify({ scripts: { lint: 'true', test: 'true', build: 'true' }, dependencies, devDependencies });
const PROJECTS = {
  nestjs: {
    checks: [
      { name: 'lint', run: 'npm run lint' },
      { name: 'testes', run: 'npm test' },
    ],
    files: {
      'package.json': manifest(
        { '@nestjs/common': '^11.0.0', '@nestjs/platform-express': '^11.0.0', 'reflect-metadata': '^0.2.0' },
        { '@nestjs/cli': '^11.0.0', 'source-map-support': '^0.5.0' },
      ),
      'app.ts': "import '@nestjs/common';\n",
      'prisma/migrations/1_init/migration.sql': 'select 1;\n',
    },
    own: /Regra de negócio fica em use case/,
    review: /há regra de negócio no controller/,
    foreign: /Next\.js|mobile first|\.harness\/design/,
  },
  nextjs: {
    checks: [
      { name: 'lint', run: 'npm run lint' },
      { name: 'testes', run: 'npm test' },
      { name: 'build', run: 'npm run build' },
    ],
    files: {
      'package.json': manifest({ next: '^15.0.0', react: '^19.0.0', 'react-dom': '^19.0.0' }),
      'app/page.tsx': "import 'next';\nimport 'react';\n",
    },
    own: /A tela é mobile first/,
    review: /a tela não é mobile first/,
    foreign: /NestJS|use case|controller/,
  },
};

describe('presets', () => {
  for (const [preset, { checks, files, own, review, foreign }] of Object.entries(PROJECTS))
    it(`${preset}: o loop entrega a fase com as regras e checagens próprias`, () => {
      const config = {
        version: 1,
        projectId: 'teste',
        preset,
        checks: [...checks, { name: 'e2e', run: 'true', when: 'last-phase' }],
      };
      withRepository(
        { ...phases(), ...files, 'torvik.config.json': JSON.stringify(config) },
        (repository) => {
          const { code, output } = repository.loop();
          assert.equal(code, 0, output);
          assert.equal(repository.commits(), 1);

          const args = repository.agentArgs();
          const prompt = args[args.indexOf('-p') + 1];
          const agents = JSON.parse(args[args.indexOf('--agents') + 1]);
          const reviewer = agents['torvik-reviewer'].prompt;
          assert.match(prompt, own);
          assert.match(reviewer, review);
          for (const text of [prompt, reviewer]) {
            assert.doesNotMatch(text, foreign);
            assert.ok(!text.includes('__'), text);
          }
          assert.deepEqual(JSON.parse(repository.hookChecks('checks')), checks.map(({ run }) => ({ run, paths: [] })));
          assert.equal(repository.hookChecks('review-checks'), '');
        },
      );
    });
});

describe('libs sem uso', () => {
  it('a que a fase instalou e não usou reprova', () =>
    check('add-unused', stopped('falhou 3 vezes', 3), phases('`lodash`.')));
  it('conta como uso o script, o tipo de lib importada e o par do framework', () =>
    assert.deepEqual(
      findUnused(
        ['@nestjs/core', 'reflect-metadata', 'jest', 'ts-jest', '@types/express', 'lodash', '@types/lodash-es'],
        ["import '@nestjs/core';\nimport type { Request } from 'express';"],
        ['NODE_ENV=test jest --runInBand'],
      ),
      ['lodash', '@types/lodash-es'],
    ));
});
