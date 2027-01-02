// What the harness finds out about a project before asking, and from where.
import assert from 'node:assert/strict';
import { chmodSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { detectProject } from '../core/detect.mjs';
import { manifest, withProject } from './project-support.mjs';

const NEST = { 'package.json': manifest({ lint: 'eslint .' }, { '@nestjs/core': '^11', '@prisma/client': '^6' }) };
const NEXT = { 'package.json': manifest({ lint: 'eslint .', build: 'next build' }, { next: '^16' }) };
const ROADMAP = '# Roadmap: loja\n\n## Funcionalidades\n';
const schema = (...fields) => `model User {\n  id String @id\n${fields.map((field) => `  ${field}\n`).join('')}}\n`;

const filesOf = (...names) => Object.fromEntries(names.map((name) => [name, 'export {};\n']));
const detectIn = (files, check) => withProject(files, (project) => check(detectProject(project.dir), project));

/** One project of each architecture. */
const ARCHITECTURES = {
  'use-cases': [NEST, ['src/users/create-user.use-case.ts', 'src/users/user.repository.ts', 'src/llm/adapters/openai.adapter.ts']],
  'ports-and-adapters': [NEST, ['src/users/domain/ports/user-store.ts', 'src/users/infra/adapters/prisma-user-store.ts']],
  'nest-modules': [NEST, ['src/users/users.module.ts', 'src/users/users.controller.ts', 'src/users/users.service.ts']],
  'feature-folders': [NEXT, ['src/features/cart/cart.tsx', 'src/features/cart/use-cart.ts']],
  layers: [NEXT, ['src/components/cart.tsx', 'src/hooks/use-cart.ts', 'src/services/cart.service.ts']],
};

describe('origem de cada descoberta', () => {
  it('NestJS: cada item com o arquivo de onde saiu', () =>
    detectIn(
      {
        ...NEST,
        ...filesOf('src/users/create-user.use-case.ts'),
        'compose.yaml': 'services: {}\n',
        'prisma/schema.prisma': schema('email String @unique'),
        'prisma/migrations/1_init/migration.sql': 'select 1;\n',
        'web/package.json': manifest({ build: 'vite build' }),
        '.env.local': 'DATABASE_URL=postgres://u:segredo@localhost/x\n',
        'docs/plano/roadmap.md': ROADMAP,
      },
      (found) => {
        assert.equal(found.name, 'Loja');
        assert.deepEqual(found.sources, {
          name: ['nome da pasta'],
          preset: ['package.json'],
          architecture: ['src/users/create-user.use-case.ts'],
          personalData: ['prisma/schema.prisma'],
          checks: ['package.json', 'web/package.json'],
          setup: ['compose.yaml', 'prisma/migrations'],
          roadmap: ['docs/plano/roadmap.md'],
          base: ['Git'],
          databaseVariables: ['.env.local'],
          skills: [],
        });
        assert.ok(!JSON.stringify(found).includes('segredo'));
      },
    ));
  it('Next.js: o que não foi achado fica sem origem', () =>
    detectIn({ ...NEXT, ...filesOf(...ARCHITECTURES.layers[1]) }, ({ sources }) => {
      assert.deepEqual(sources.preset, ['package.json']);
      assert.deepEqual(sources.checks, ['package.json']);
      assert.deepEqual(sources.architecture, ['src/components', 'src/hooks', 'src/services']);
      for (const name of ['personalData', 'setup', 'roadmap', 'databaseVariables']) assert.deepEqual(sources[name], [], name);
    }));
});

describe('arquitetura', () => {
  for (const [name, [project, files]] of Object.entries(ARCHITECTURES))
    it(`reconhece ${name}`, () => detectIn({ ...project, ...filesOf(...files) }, ({ architecture }) => assert.equal(architecture, name)));

  for (const [reason, project, files] of [
    ['use cases e portas', NEST, [...ARCHITECTURES['use-cases'][1], ...ARCHITECTURES['ports-and-adapters'][1]]],
    ['use cases e módulos', NEST, [...ARCHITECTURES['use-cases'][1], ...ARCHITECTURES['nest-modules'][1]]],
    ['funcionalidades e camadas', NEXT, [...ARCHITECTURES['feature-folders'][1], ...ARCHITECTURES.layers[1]]],
    ['nenhum sinal', NEST, ['src/main.ts']],
    ['só os arquivos que o Nest cria', NEST, ['src/app.module.ts', 'src/app.controller.ts', 'src/app.service.ts']],
    ['só uma parte das camadas', NEXT, ['src/components/cart.tsx', 'src/hooks/use-cart.ts']],
    ['sinal de outro tipo de projeto', NEXT, ARCHITECTURES['use-cases'][1]],
    ['tipo de projeto desconhecido', { 'package.json': manifest({}) }, ARCHITECTURES['use-cases'][1]],
  ])
    it(`sem resposta: ${reason}`, () =>
      detectIn({ ...project, ...filesOf(...files) }, ({ architecture, sources }) => {
        assert.equal(architecture, null);
        assert.deepEqual(sources.architecture, []);
      }));

  it('arquivo de teste não é sinal nem origem', () =>
    detectIn(
      { ...NEST, ...filesOf('src/a/use-cases/__tests__/a.ts', 'src/a/use-cases/b.spec.ts', 'src/b/ports/_tests_/x.ts', 'src/a/use-cases/create.ts') },
      ({ architecture, sources }) => {
        assert.equal(architecture, 'use-cases');
        assert.deepEqual(sources.architecture, ['src/a/use-cases/create.ts']);
      },
    ));
  it('o front em outra pasta e as dependências não contam', () =>
    detectIn(
      {
        ...NEST,
        ...filesOf(...ARCHITECTURES['use-cases'][1], 'web/src/ports/api.ts', 'node_modules/x/src/ports/x.ts', 'dist/ports/x.ts'),
        'web/package.json': manifest({}),
      },
      ({ architecture }) => assert.equal(architecture, 'use-cases'),
    ));
});

describe('dados pessoais', () => {
  for (const [name, file, text, fields] of [
    ['e-mail no esquema', 'prisma/schema.prisma', schema('email String @unique', 'cpf String?'), ['email', 'cpf']],
    ['nome composto', 'prisma/schema.prisma', schema('phoneNumber String', 'deliveryAddress Json'), ['phoneNumber', 'deliveryAddress']],
    ['esquema dividido', 'prisma/schema/user.prisma', schema('telefone String'), ['telefone']],
    ['migration em SQL', 'db/migrations/0001_init.sql', 'CREATE TABLE "users" ("id" UUID, "cpf" VARCHAR(11));\n', ['cpf']],
    ['coluna acrescentada', 'db/migrations/0002_more.sql', 'ALTER TABLE users ADD COLUMN endereco text;\n', ['endereco']],
    ['migration em TypeScript', 'src/migrations/1-init.ts', 'await q.query(`CREATE TABLE "user" ("id" uuid, "email" character varying)`);\n', ['email']],
  ])
    it(`${name}: responde sim e mostra o campo`, () =>
      detectIn({ ...NEST, [file]: text }, (found) => {
        assert.equal(found.personalData, true);
        assert.deepEqual(found.personalFields, fields);
        assert.deepEqual(found.sources.personalData, [file]);
      }));

  for (const [name, files] of [
    ['sem esquema', {}],
    ['sem campo pessoal', { 'prisma/schema.prisma': schema('title String', 'price Decimal') }],
    ['preferência não é dado', { 'prisma/schema.prisma': schema('notifyByEmail Boolean', '// cpf String') }],
    ['valor de enum não é campo', { 'prisma/schema.prisma': 'enum Channel {\n  EMAIL\n  PHONE\n}\n' }],
    ['comentário e índice em SQL', { 'db/migrations/1.sql': '-- email text\nCREATE INDEX i ON users (email);\n' }],
    ['campo que saiu do esquema', { 'prisma/schema.prisma': schema('title String'), 'prisma/migrations/1/migration.sql': 'CREATE TABLE u (email TEXT);\n' }],
  ])
    it(`${name}: fica sem resposta, e não "não"`, () =>
      detectIn({ ...NEST, ...files }, ({ personalData }) => assert.equal(personalData, null)));
});

describe('roadmap', () => {
  for (const file of ['docs/plano/roadmap.md', '.harness/specs/roadmap.md', 'ROADMAP.md'])
    it(`acha ${file}`, () => detectIn({ ...NEXT, [file]: ROADMAP }, ({ roadmap }) => assert.equal(roadmap, file)));
  it('com dois, fica sem resposta', () =>
    detectIn({ ...NEXT, 'docs/a/roadmap.md': ROADMAP, 'docs/b/roadmap.md': ROADMAP }, ({ roadmap }) => assert.equal(roadmap, null)));
  it('fora do formato, não é um roadmap do harness', () =>
    detectIn({ ...NEXT, 'docs/roadmap.md': '# Ideias\n' }, ({ roadmap }) => assert.equal(roadmap, null)));
});

describe('arquivo que não dá para ler', () => {
  it('package.json inválido em uma subpasta: só ela fica de fora', () =>
    detectIn({ ...NEST, 'web/package.json': '{', 'admin/package.json': manifest({ build: 'vite build' }) }, (found) => {
      assert.deepEqual(found.checks.map(({ name }) => name), ['prisma', 'lint', 'admin']);
      assert.deepEqual(found.unreadable, ['web/package.json']);
    }));
  it('package.json inválido na raiz: para tudo, como antes', () =>
    withProject({ 'package.json': '{' }, ({ dir }) => assert.throws(() => detectProject(dir), /não é um JSON válido/)));

  for (const [file, name, missing] of [
    ['prisma/schema.prisma', 'personalData', null],
    ['docs/roadmap.md', 'roadmap', null],
    ['.env', 'databaseVariables', []],
  ])
    it(`${file} sem permissão: só ${name} fica sem resposta`, () =>
      withProject({ ...NEST, ...filesOf('src/a.use-case.ts'), [file]: 'x\n' }, ({ dir }) => {
        chmodSync(path.join(dir, file), 0);
        const found = detectProject(dir);
        assert.deepEqual(found[name], missing);
        assert.deepEqual(found.unreadable, [file]);
        assert.equal(found.architecture, 'use-cases');
      }));
});

describe('tvk init mostra a leitura', () => {
  it('antes da primeira pergunta, só o que precisa de atenção; as descobertas ficam no resumo', () =>
    withProject(
      {
        ...NEST,
        ...filesOf('src/users/create-user.use-case.ts'),
        'prisma/schema.prisma': schema('email String'),
        'docs/plano/roadmap.md': ROADMAP,
        '.env': 'DATABASE_URL=postgres://u:segredo@localhost/x\n',
        'web/package.json': '{',
      },
      (project) => {
        const { code, output } = project.vik(['init'], ['', '']);
        assert.equal(code, 0, output);
        const [opening, questions] = output.split('Qual é o nome do projeto?');
        assert.ok(questions, output);
        assert.match(opening, /Não consegui ler: web\/package\.json/);
        assert.doesNotMatch(opening, /descobri|identifiquei|, pelo /i);
        const [, summary] = questions.split('Vai para o torvik.config.json:');
        for (const text of [
          /Tipo do projeto +NestJS, pelo package\.json/,
          /Arquitetura +Use cases com repositório abstrato, pelo src\/users\/create-user\.use-case\.ts/,
          /Dados pessoais +sim \(email\), pelo prisma\/schema\.prisma/,
          /Checagens +prisma, lint, pelo package\.json/,
          /Roadmap +docs\/plano\/roadmap\.md/,
          /Branch base +main, pelo Git/,
          /Variáveis locais +DATABASE_URL, pelo \.env/,
        ])
          assert.match(summary, text);
        assert.ok(!output.includes('segredo'), output);
        // What was found is not asked.
        const config = project.config();
        assert.equal(config.architecture, 'use-cases');
        assert.equal(config.personalData, true);
        assert.equal(config.tasks.roadmap, 'docs/plano/roadmap.md');
        assert.ok(!project.read('torvik.config.json').includes('segredo'));
      },
    ));

  it('sem nada que precise de atenção, vai direto às perguntas', () =>
    withProject(NEXT, (project) =>
      assert.match(project.vik(['init'], ['']).output, /^Projeto: .+\n\nEnter aceita .+ nada é gravado\.\n\nQual é o nome do projeto\?\nResposta /)));

  it('a arquitetura achada não é sugerida para outro tipo de projeto', () =>
    withProject({ ...NEST, ...filesOf('src/a.use-case.ts') }, (project) => {
      const { code, output } = project.vik(['init', '--full'], ['', '2', '', 'n', ...Array(25).fill('')]);
      assert.equal(code, 0, output);
      assert.equal(project.config().preset, 'nextjs');
      assert.ok(!('architecture' in project.config()), output);
    }));

  it('com o .env sem permissão, termina e diz o que impede a execução', () =>
    withProject({ ...NEXT, '.env': 'x\n' }, (project) => {
      chmodSync(path.join(project.dir, '.env'), 0);
      const { code, output } = project.vik(['init'], ['', '', 'n', '']);
      assert.equal(code, 0, output);
      assert.equal(output.match(/Não consegui ler \.env/g)?.length, 1, output);
    }));
});
