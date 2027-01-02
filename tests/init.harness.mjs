// Detection, `tvk init`, `tvk config` and `tvk refine`.
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { describe, it } from 'node:test';

import { architecturesOf } from '../core/architectures.mjs';
import { parseConfig } from '../core/config.mjs';
import { detectProject } from '../core/detect.mjs';
import { refineInstructions } from '../core/refine.mjs';
import { createProject, manifest, withProject } from './project-support.mjs';
import { CONFIG } from './support.mjs';

const NEST = {
  'package.json': manifest(
    { lint: 'eslint .', test: 'jest', build: 'nest build', 'test:e2e': 'jest --config e2e', 'test:watch': 'jest --watch' },
    { '@nestjs/core': '^11', '@prisma/client': '^6' },
  ),
  'package-lock.json': '{}',
  'docker-compose.yml': 'services: {}\n',
  'prisma/migrations/1_init/migration.sql': 'select 1;\n',
  '.gitignore': '.env\n',
  '.env': 'DATABASE_URL=postgres://u:segredo@localhost/x\nPORT=3000\n',
  '.claude/skills/prisma/SKILL.md': 'x\n',
  'web/package.json': manifest({ build: 'vite build' }),
};
const NEXT = {
  'package.json': manifest({ lint: 'eslint .', test: 'vitest run', build: 'next build', 'type-check': 'tsc --noEmit' }, { next: '^16' }),
};
const names = ({ checks }) => checks.map(({ name }) => name);
/** Name, architecture, personal data and confirmation. */
const QUICK_NEXT = ['', '', 'n', ''];

const detectIn = (files, check) => withProject(files, ({ dir }) => check(detectProject(dir)));

describe('detecção', () => {
  it('NestJS com Prisma, Docker, skills e front em outra pasta', () =>
    detectIn(NEST, (found) => {
      assert.deepEqual(
        [found.preset, found.manager, found.base, found.isEmpty],
        ['nestjs', 'npm', 'main', false],
      );
      assert.deepEqual(names(found), ['prisma', 'lint', 'testes', 'build', 'e2e', 'web']);
      assert.equal(found.checks.find(({ name }) => name === 'e2e').when, 'last-phase');
      assert.deepEqual(found.checks.at(-1), { name: 'web', run: 'npm --prefix web run build', paths: ['web'] });
      assert.deepEqual(found.setup, ['docker compose up -d --wait', 'npx prisma migrate deploy']);
      assert.deepEqual(found.databaseVariables, ['DATABASE_URL']);
      assert.deepEqual(found.skills, ['prisma']);
    }));
  it('Next.js', () =>
    detectIn(NEXT, (found) => {
      assert.equal(found.preset, 'nextjs');
      assert.deepEqual(names(found), ['lint', 'typecheck', 'testes', 'build']);
    }));
  for (const [name, dependencies, devDependencies, preset] of [
    ['React com Vite', { react: '^19' }, { vite: '^8' }, 'vite'],
    ['Vite sem React: o tipo é perguntado', { vue: '^3' }, { vite: '^8' }, null],
    ['Vite só como ferramenta do NestJS', { '@nestjs/core': '^11', react: '^19' }, { vite: '^8' }, 'nestjs'],
    ['Vite só como ferramenta do Next.js', { next: '^16', react: '^19' }, { vite: '^8' }, 'nextjs'],
  ])
    it(name, () =>
      detectIn({ 'package.json': JSON.stringify({ dependencies, devDependencies }) }, (found) => assert.equal(found.preset, preset)));
  it('sem testes: o aviso do npm e o modo de observação não são checagem', () =>
    detectIn(
      { 'package.json': manifest({ test: 'echo "Error: no test specified" && exit 1', lint: 'eslint --watch' }, { next: '1' }) },
      (found) => assert.deepEqual(found.checks, []),
    ));
  it('gerenciador pelo lock, e base pela branch que existe', () =>
    withProject({ ...NEXT, 'pnpm-lock.yaml': '' }, ({ dir, git }) => {
      git('branch', '-m', 'master');
      assert.equal(detectProject(dir).manager, 'pnpm');
      assert.equal(detectProject(dir).base, 'master');
    }));
});

describe('tvk init', () => {
  it('modo rápido: grava o que foi detectado', () =>
    withProject(NEXT, (project) => {
      const { code, output } = project.vik(['init'], QUICK_NEXT);
      assert.equal(code, 0, output);
      const config = project.config();
      parseConfig(JSON.stringify(config));
      assert.equal(config.preset, 'nextjs');
      assert.match(config.projectId, /^[0-9a-f]{8}$/);
      assert.deepEqual(names(config), ['lint', 'typecheck', 'testes', 'build']);
      assert.ok(!('architecture' in config) && !('name' in config));
      assert.match(output, /Commite os arquivos novos/);
    }));

  it('modo rápido com banco: protege a variável sem mostrar o valor', () =>
    withProject(NEST, (project) => {
      // Corrects the checks, the fifth item, before accepting.
      const { code, output } = project.vik(['init'], ['', '2', 's', '5', '2,3', 'tipos: npx tsc --noEmit', '', '']);
      assert.equal(code, 0, output);
      const config = project.config();
      assert.equal(config.architecture, 'use-cases');
      assert.equal(config.personalData, true);
      assert.deepEqual(config.checks, [
        { name: 'lint', run: 'npm run lint' },
        { name: 'testes', run: 'npm test' },
        { name: 'tipos', run: 'npx tsc --noEmit' },
      ]);
      assert.deepEqual(config.protect.localEnv, ['DATABASE_URL']);
      assert.ok(!output.includes('segredo'), output);
    }));

  it('modo completo: pergunta tudo, e resposta inválida se repete', () =>
    withProject(NEXT, (project) => {
      const answers = [
        'Síndico IA', '2', 'docs/arquitetura.md', 'n', '1,3', '', '', // name to checks, no setup
        'n', '', 'nao existe', 'main', 'feat/x', 'tarefa/{feature}', 's', // Git
        '1', 's', 'haiku', 'sonnet', '', 'high', 'opus', 'gemini-4-carbon', '', '', 'high', '0', '4', '45m', '7.5', // agent, models and limits
        '10m', '3', '1h', // failure and quota
        '', 'STRIPE_KEY', '', 'infra', '', 'vercel', '', // protection
        's',
      ];
      const { code, output } = project.vik(['init', '--full'], answers);
      assert.equal(code, 0, output);
      assert.match(output, /architecture: arquivo não encontrado: docs\/arquitetura\.md/);
      assert.match(output, /providers\.agy\.implement\.model: o modelo "opus" não existe no Antigravity CLI/);
      const { projectId, ...config } = project.config();
      assert.deepEqual(config, {
        version: 1,
        preset: 'nextjs',
        name: 'Síndico IA',
        checks: [{ name: 'lint', run: 'npm run lint' }, { name: 'testes', run: 'npm test' }],
        architecture: 'docs/arquitetura.md',
        personalData: false,
        setup: [],
        git: { visible: false, base: 'main', branch: 'tarefa/{feature}', openPr: true },
        tasks: { roadmap: '.harness/specs/roadmap.md' },
        provider: 'claude',
        fallback: true,
        models: { implement: 'haiku', review: 'sonnet' },
        providers: {
          claude: { review: { effort: 'high' } },
          agy: { implement: { model: 'gemini-4-carbon' }, review: { model: 'gemini-4-neon', effort: 'high' } },
        },
        limits: { attempts: 4, timeout: '45m', maxCostUsd: 7.5 },
        onFailure: { countdown: '10m', maxFailedInRow: 3 },
        onQuota: { maxWait: '1h' },
        protect: { localEnv: [], blankEnv: ['STRIPE_KEY'], paths: ['infra'], commands: ['vercel'] },
      }, output);
      assert.match(output, /git\.branch: informe um nome sem espaços, com \{feature\}/);
      assert.match(output, /limits\.attempts: informe um número inteiro/);
    }));

  it('oferece os avisos no fim, e desistir deles não desfaz nada', () => {
    for (const [answers, message] of [
      [['s', 'http://127.0.0.1:9/', 'chave', '1', '123456789012345678', '1'], /mantido sem confirmação: Discord …5678/],
      [['s', 'http://127.0.0.1:9/', 'chave', '1'], /Próximo passo/],
    ])
      withProject(NEXT, (project) => {
        const { code, output } = project.vik(['init'], [...QUICK_NEXT, ...answers]);
        assert.equal(code, 0, output);
        assert.match(output, message);
        assert.ok(project.has('torvik.config.json'));
        assert.ok(!project.read('torvik.config.json').includes('123456789012345678'));
      });
  });

  it('cancelar ou recusar no fim não grava nada', () => {
    for (const answers of [['', ''], [...QUICK_NEXT.slice(0, -1), 'n']])
      withProject(NEXT, (project) => {
        const { code, output } = project.vik(['init'], answers);
        assert.equal(code, 1, output);
        assert.match(output, /Nada foi gravado/);
        assert.equal(project.git('status', '--porcelain'), '');
      });
    withProject({}, (project) => {
      assert.match(project.vik(['init'], ['1']).output, /Nada foi gravado/);
      assert.deepEqual(readdirSync(project.dir), []);
    }, { isRepository: false });
  });

  for (const [name, files, message] of [
    ['já configurado', { ...NEXT, 'torvik.config.json': '{}' }, /Use `tvk config`/],
    ['com pnpm', { ...NEXT, 'pnpm-lock.yaml': '' }, /usa pnpm.*só funciona com npm/],
    ['de outra linguagem', { 'main.py': 'x\n' }, /Não há package\.json/],
  ])
    it(`recusa projeto ${name}`, () =>
      withProject(files, (project) => {
        const { code, output } = project.vik(['init']);
        assert.equal(code, 1);
        assert.match(output, message);
      }));
});

describe('pasta vazia', () => {
  /** An approved base and a feature after it. */
  function createEmpty(preset) {
    const project = createProject({}, { isRepository: false });
    const { code, output } = project.vik(['init'], ['', preset, '', 'n', '']);
    assert.equal(code, 0, output);
    const base = project.read('docs/specs/fases-base.md');
    project.write('docs/specs/fases-base.md', base.replace('\n', '\n\n**Status:** aprovada\n'));
    project.write('docs/specs/fases-login.md', '# Fases: login\n\n**Status:** aprovada\n\n## Fase 1: login\n\n| 1.1 Exemplo | teste |\n');
    const row = '| 2 | `login` | x | 1 | [f](fases-login.md) | pendente |\n';
    project.write('docs/specs/roadmap.md', project.read('docs/specs/roadmap.md') + row);
    project.git('add', '-A');
    project.git('commit', '-qm', 'docs: approve');
    return project;
  }

  for (const [answer, preset] of [['1', 'nestjs'], ['2', 'nextjs'], ['3', 'vite']])
    it(`${preset}: a primeira funcionalidade cria a base, e os comandos são gravados`, () => {
      const project = createEmpty(answer);
      try {
        const { code, output } = project.roadmap({ FAKE_MODE: 'scaffold' });
        assert.equal(code, 0, output);
        const saved = JSON.parse(project.git('show', 'feat/base:torvik.config.json'));
        assert.deepEqual(names(saved), ['lint', 'testes', 'build', 'e2e']);
        assert.equal(saved.preset, preset);
        assert.equal(project.git('status', '--porcelain'), '');
        assert.equal(project.git('show', 'main:torvik.config.json').includes('npm test'), false);
      } finally {
        project.remove();
      }
    });

  it('sem o tipo Outro, que não tem base para criar', () =>
    withProject({}, (project) => {
      const { output } = project.vik(['init'], ['', '4', 'other']);
      assert.doesNotMatch(output, /4\) Outro/);
      assert.equal(output.match(/Responda de 1 a 3\./g)?.length, 2, output);
    }, { isRepository: false }));

  it('os comandos novos já conferem a base, e valem ao retomar pela main', () => {
    const project = createEmpty('1');
    try {
      const failed = project.roadmap({ FAKE_MODE: 'scaffold-red', RALPH_MAX_ATTEMPTS: '1' });
      assert.equal(failed.code, 1, failed.output);
      assert.match(failed.output, /checagens falharam/);
      const delivered = project.roadmap({ FAKE_MODE: 'scaffold', FAKE_FAIL: 'docs/specs/fases-login.md', RALPH_RESTART: '1', RALPH_MAX_ATTEMPTS: '1' });
      assert.match(delivered.output, /Checagens do projeto gravadas/, delivered.output);
      project.git('switch', '-q', 'main');
      const resumed = project.roadmap({ FAKE_MODE: 'red', RALPH_MAX_ATTEMPTS: '1' });
      assert.match(resumed.output, /checagens falharam/, resumed.output);
      assert.doesNotMatch(resumed.output, /nenhuma checagem configurada/);
    } finally {
      project.remove();
    }
  });
});

describe('tvk config', () => {
  const CONFIGURED = { ...NEXT, 'torvik.config.json': JSON.stringify({ ...CONFIG, git: { base: 'main' }, limits: { attempts: 2 } }) };
  const position = (output, name) => output.match(new RegExp(`(\\d+)\\) ${name}`))[1];

  it('altera uma resposta sem mexer nas outras', () =>
    withProject(CONFIGURED, (project) => {
      const before = project.config();
      const timeout = position(project.vik(['config'], ['']).output, 'Limite de cada sessão');
      const { code, output } = project.vik(['config'], [timeout, '1x', '1h', '']);
      assert.equal(code, 0, output);
      assert.match(output, /limits\.timeout: use um número seguido/);
      assert.deepEqual(project.config(), { ...before, limits: { attempts: 2, timeout: '1h' } });
    }));
  it('nome do projeto: grava só esse campo, e pode ser retirado', () =>
    withProject(CONFIGURED, (project) => {
      const before = project.config();
      const name = position(project.vik(['config'], ['']).output, 'Nome do projeto');
      const { code, output } = project.vik(['config'], [name, 'Síndico IA', '']);
      assert.equal(code, 0, output);
      assert.match(output, /Gravado\. Nome do projeto: Síndico IA/);
      assert.deepEqual(project.config(), { ...before, name: 'Síndico IA' });
      project.vik(['config'], [name, '-', '']);
      assert.deepEqual(project.config(), { ...before, name: null });
      parseConfig(project.read('torvik.config.json'));
    }));
  it('checagens: mantém as atuais e oferece a detectada que falta', () =>
    withProject(CONFIGURED, (project) => {
      const checks = position(project.vik(['config'], ['']).output, 'Checagens');
      project.vik(['config'], [checks, '1,2,3,4', '', '']);
      assert.deepEqual(names(project.config()), ['lint', 'testes', 'build', 'typecheck']);
    }));
  it('modelos e esforço dos agentes: recusa nome inválido e limpa esforço ao voltar ao padrão', () =>
    withProject(CONFIGURED, (project) => {
      const list = project.vik(['config'], ['']).output;
      const claudeEffort = position(list, 'Claude: esforço \\(rev\\.\\)');
      const agyModel = position(list, 'Agy: implementa');
      const agyEffort = position(list, 'Agy: esforço \\(rev\\.\\)');
      const { code, output } = project.vik(['config'], [claudeEffort, 'high', agyModel, 'sonnet', 'gemini-4-carbon', agyEffort, 'high', '']);
      assert.equal(code, 0, output);
      assert.match(output, /providers\.agy\.implement\.model: o modelo "sonnet" não existe no Antigravity CLI/);
      assert.match(output, /Agy: esforço \(impl\.\)\s+Padrão do modelo/);
      assert.deepEqual(project.config().providers, {
        claude: { review: { effort: 'high' } },
        agy: { implement: { model: 'gemini-4-carbon' }, review: { effort: 'high' } },
      });
      project.vik(['config'], [claudeEffort, '1', agyEffort, '1', '']);
      assert.deepEqual(project.config().providers, { agy: { implement: { model: 'gemini-4-carbon' } } });
      parseConfig(project.read('torvik.config.json'));
    }));
  it('sem configuração, aponta o init', () =>
    withProject(NEXT, (project) => assert.match(project.vik(['config']).output, /Crie com `tvk init`/)));
});

describe('tvk refine', () => {
  it('abre o Claude Code com as instruções e o pedido', () =>
    withProject({ ...NEXT, 'torvik.config.json': JSON.stringify(CONFIG) }, (project) => {
      const { code } = project.vik(['refine', 'quero', 'login'], [], { FAKE_MODE: 'pass' });
      assert.equal(code, 0);
      const [flag, instructions, request] = project.read('../agent-runs.args').split('\0');
      assert.equal(flag, '--append-system-prompt');
      assert.match(instructions, /^# Refinar o projeto/);
      assert.equal(request, 'quero login');
    }));
  it('as instruções citam os caminhos do projeto e não deixam marcador', () => {
    const text = refineInstructions(parseConfig(JSON.stringify(CONFIG)));
    assert.match(text, /`\.harness\/specs\/fases-<nome>\.md`/);
    assert.match(text, /`npm test`/);
    assert.doesNotMatch(text, /__[A-Z]+__/);
  });

  it('os documentos dos modelos são aceitos pelo loop', () => {
    const text = refineInstructions(parseConfig(JSON.stringify({ ...CONFIG, tasks: {} })));
    const [roadmap, spec] = [...text.matchAll(/```markdown\n([\s\S]*?)```/g)].map(([, block]) => block);
    const fill = (block, name) =>
      block
        .replaceAll('<outro-nome>', 'perfil')
        .replaceAll('<nome>', name)
        .replace('`<tipo>(<escopo>): <descrição curta, em inglês>`', '`feat(login): add the login form`')
        .replace(/<[^>]+>/g, 'texto');
    const files = {
      ...NEXT,
      'package.json': manifest({ lint: 'true', test: 'true', build: 'true' }, { next: '^16' }),
      'app.ts': "import 'next';\n",
      'torvik.config.json': JSON.stringify({ ...CONFIG, tasks: {} }),
      'docs/specs/roadmap.md': fill(roadmap, 'login'),
      'docs/specs/fases-login.md': fill(spec, 'login').replace('\n', '\n\n**Status:** aprovada\n'),
      'docs/specs/fases-perfil.md': fill(spec, 'perfil').replace('\n', '\n\n**Status:** aprovada\n'),
    };
    withProject(files, (project) => {
      const { code, output } = project.roadmap({ FAKE_MODE: 'pass' });
      assert.equal(code, 0, output);
      assert.match(project.git('log', '--format=%s', 'feat/login'), /^feat\(login\): add the login form$/m);
    });
  });
});

it('toda arquitetura da lista serve a um dos tipos', () => {
  for (const preset of ['nestjs', 'nextjs', 'vite']) assert.ok(architecturesOf(preset).length >= 2);
});
