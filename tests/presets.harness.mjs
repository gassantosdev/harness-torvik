// The same loop on a project of each type.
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
    own: /Regra de negócio nunca fica no controller/,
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
  vite: {
    checks: [{ name: 'build', run: 'npm run build' }],
    files: {
      'package.json': manifest({ react: '^19.0.0', 'react-dom': '^19.0.0' }, { vite: '^8.0.0' }),
      'src/main.tsx': "import 'react';\n",
    },
    own: /Projeto React com Vite/,
    review: /para uma variável `VITE_\*`/,
    foreign: /Next|Server Component|NestJS|controller/,
  },
  other: {
    checks: [{ name: 'lint', run: 'npm run lint' }],
    files: { 'package.json': manifest({ express: '^5.0.0' }), 'src/main.ts': "import 'express';\n" },
    own: /vale o padrão que o código já segue/,
    review: /foge, sem motivo, do padrão/,
    foreign: /Next|React|Vite|NestJS|mobile first|controller/,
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

describe('arquitetura e permissões', () => {
  const read = (changes, look) => {
    const config = JSON.stringify({ version: 1, projectId: 'teste', preset: 'nestjs', checks: [], ...changes });
    withRepository({ ...phases(), 'docs/arq.md': 'x\n', 'torvik.config.json': config }, (repository) => {
      const { code, output } = repository.loop();
      assert.equal(code, 0, output);
      const args = repository.agentArgs();
      const valueOf = (flag) => args[args.indexOf(flag) + 1];
      look(valueOf('-p'), JSON.parse(valueOf('--agents'))['torvik-reviewer'].prompt, JSON.parse(valueOf('--settings')).permissions.allow);
    });
  };
  it('as regras escolhidas chegam ao agente e ao revisor', () =>
    read({ architecture: 'ports-and-adapters', personalData: true }, (prompt, reviewer) => {
      for (const text of [prompt, reviewer]) {
        assert.match(text, /O domínio não importa framework/);
        assert.match(text, /LGPD/);
      }
      assert.match(reviewer, /Reprove também o código novo que foge destas regras/);
    }));
  it('um documento do projeto também serve', () =>
    read({ architecture: 'docs/arq.md' }, (prompt, reviewer) => {
      for (const text of [prompt, reviewer]) assert.match(text, /leia `docs\/arq\.md`/);
    }));
  it('sem escolha, só valem as do tipo do projeto', () =>
    read({}, (prompt, reviewer) => {
      for (const text of [prompt, reviewer]) assert.doesNotMatch(text, /Arquitetura:|LGPD|foge destas/);
    }));
  it('cada tipo libera os seus comandos e sites', () => {
    read({}, (_, __, allow) => {
      assert.ok(allow.includes('Bash(npx prisma validate)') && allow.includes('Bash(npm test:*)'));
      assert.ok(!allow.includes('WebFetch(domain:nextjs.org)'));
    });
    read({ preset: 'nextjs' }, (_, __, allow) => {
      assert.ok(allow.includes('WebFetch(domain:nextjs.org)'));
      assert.ok(!allow.some((rule) => rule.includes('prisma')));
    });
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
