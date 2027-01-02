// What `tvk init` still asks after reading the project, how it explains each
// question, and the summary where an answer can be corrected.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import { describe, it } from 'node:test';

import { QUESTIONS } from '../core/config-questions.mjs';
import { explain } from '../core/question-help.mjs';
import { until } from './menu-support.mjs';
import { createProject, manifest, withProject } from './project-support.mjs';
import { CONFIG, ROOT } from './support.mjs';

const ROADMAP = '# Roadmap: loja\n\n## Funcionalidades\n';
const NEXT = { 'package.json': manifest({ lint: 'eslint .', test: 'vitest run' }, { next: '^16' }) };
const UNKNOWN_ARCHITECTURE = {
  'package.json': manifest({ lint: 'eslint .', test: 'jest' }, { '@nestjs/core': '^11' }),
  'prisma/schema.prisma': 'model User {\n  id String @id\n  email String\n}\n',
  'compose.yaml': 'services: {}\n',
  'docs/plano/roadmap.md': ROADMAP,
};
/** The reading answers everything. */
const KNOWN = { ...UNKNOWN_ARCHITECTURE, 'src/users/create-user.use-case.ts': 'export {};\n' };

/** The ones asked without --full: the question is enough. */
const SELF_EXPLAINED = ['Nome do projeto', 'Tipo do projeto', 'Arquitetura', 'Dados pessoais', 'Roadmap'];
const MAX_LINES = 4;
const MAX_COLUMNS = 80;
const GROUPS = ['Descobri', 'Você respondeu', 'Padrão'];

const questionOf = (name) => QUESTIONS.find((question) => question.name === name);
const numberOf = (name) => String(QUESTIONS.indexOf(questionOf(name)) + 1);
const textOf = (name) => explain(questionOf(name)).join('\n') || questionOf(name).label;
/** The names of the questions made, in order. Each explanation is unique, and so is the label of the one without it. */
const askedIn = (output) =>
  QUESTIONS.map(({ name }) => ({ name, at: output.indexOf(textOf(name)) }))
    .filter(({ at }) => at >= 0)
    .sort((a, b) => a.at - b.at)
    .map(({ name }) => name);

/** Each summary shown, as { group: { item: value } }. */
function summariesIn(output) {
  return output.split('Vai para o torvik.config.json:').slice(1).map((text) => {
    const groups = {};
    let group;
    for (const line of text.split('\n')) {
      if (GROUPS.includes(line)) groups[(group = line)] = {};
      const [, name, value] = line.match(/^ +\d+\) (.{24}) (.*)$/) ?? [];
      if (name) groups[group][name.trim()] = value;
    }
    return groups;
  });
}

function init(files, answers, check, args = []) {
  withProject(files, (project) => {
    const result = project.vik(['init', ...args], answers);
    check({ ...result, project });
  });
}

describe('perguntar só o que faltou', () => {
  it('com tudo descoberto: o nome, a confirmação e os avisos', () =>
    init(KNOWN, ['', '', 'n'], ({ code, output, project }) => {
      assert.equal(code, 0, output);
      assert.deepEqual(askedIn(output), ['Nome do projeto']);
      assert.match(output, /Gravar\?.*[\s\S]*Receber avisos/);
      const config = project.config();
      assert.equal(config.preset, 'nestjs');
      assert.equal(config.architecture, 'use-cases');
      assert.equal(config.personalData, true);
      assert.deepEqual(config.checks.map(({ name }) => name), ['lint', 'testes']);
      assert.deepEqual(config.setup, ['docker compose up -d --wait']);
      assert.equal(config.tasks.roadmap, 'docs/plano/roadmap.md');
    }));

  it('sem sinal de arquitetura: pergunta também a arquitetura', () =>
    init(UNKNOWN_ARCHITECTURE, ['', '2', '', 'n'], ({ code, output, project }) => {
      assert.equal(code, 0, output);
      assert.deepEqual(askedIn(output), ['Nome do projeto', 'Arquitetura']);
      assert.equal(project.config().architecture, 'use-cases');
    }));

  it('sem sinal do tipo: pergunta também o tipo, e exige resposta', () =>
    init({ 'package.json': manifest({}) }, ['', '', '1', '', 'n', '', 'n'], ({ code, output, project }) => {
      assert.equal(code, 0, output);
      assert.deepEqual(askedIn(output), ['Nome do projeto', 'Tipo do projeto', 'Arquitetura', 'Dados pessoais']);
      assert.match(output, /Responda de 1 a 4\./);
      assert.equal(project.config().preset, 'nestjs');
      assert.match(output, /Não achei comandos de checagem/);
    }));

  it('tipo Outro: não pergunta a arquitetura, que não tem opções', () =>
    init({ 'package.json': manifest({ lint: 'eslint .' }) }, ['', '4', 'n', '', 'n'], ({ code, output, project }) => {
      assert.equal(code, 0, output);
      assert.deepEqual(askedIn(output), ['Nome do projeto', 'Tipo do projeto', 'Dados pessoais']);
      assert.doesNotMatch(output, /Por quê:|Exemplo:|Recomendação:/);
      assert.equal(project.config().preset, 'other');
    }));

  it('dados pessoais sem sinal: Enter não vale como "não"', () => {
    for (const args of [[], ['--full']])
      init(NEXT, args.length > 0 ? ['', '', '', ''] : ['', '', ''], ({ code, output, project }) => {
        assert.equal(code, 1, output);
        assert.match(output, /Resposta \(s\/n\): Responda s ou n\./);
        assert.ok(!project.has('torvik.config.json'));
      }, args);
    init(NEXT, ['', '', '', 'n', '', 'n'], ({ code, output, project }) => {
      assert.equal(code, 0, output);
      assert.equal(project.config().personalData, false);
    });
  });

  it('dois roadmaps: mostra os dois e exige resposta', () => {
    const files = { ...KNOWN, 'docs/outro/roadmap.md': ROADMAP };
    init(files, ['', '', 'docs/outro/roadmap.md', '', 'n'], ({ code, output, project }) => {
      assert.equal(code, 0, output);
      assert.deepEqual(askedIn(output), ['Nome do projeto', 'Roadmap']);
      assert.match(output, /Achei mais de um: docs\/outro\/roadmap\.md e docs\/plano\/roadmap\.md/);
      assert.match(output, /tasks\.roadmap: informe um caminho/);
      assert.equal(project.config().tasks.roadmap, 'docs/outro/roadmap.md');
    });
  });

  it('nome: o da pasta não é gravado, outro é', () => {
    init(KNOWN, ['', '', 'n'], ({ output, project }) => {
      assert.match(output, /Resposta .*\[Loja\]/);
      assert.ok(!('name' in project.config()));
    });
    init(KNOWN, ['Loja da Ana', '', 'n'], ({ project }) => assert.equal(project.config().name, 'Loja da Ana'));
  });
});

describe('explicação de cada pergunta', () => {
  for (const name of SELF_EXPLAINED) it(`${name}: só a pergunta`, () => assert.deepEqual(explain(questionOf(name)), []));

  for (const question of QUESTIONS.filter(({ name }) => !SELF_EXPLAINED.includes(name)))
    it(`${question.name}: motivo, exemplo e recomendação`, () => {
      const lines = explain(question);
      assert.ok(lines.length <= MAX_LINES, lines.join('\n'));
      for (const line of lines) assert.ok(line.length <= MAX_COLUMNS, `${line.length} colunas: ${line}`);
      const starts = ['Por quê: ', 'Exemplo: ', 'Recomendação: '];
      assert.deepEqual(starts.map((start) => lines.filter((line) => new RegExp(`^  ${start}\\S`).test(line)).length), [1, 1, 1]);
    });

  it('o teto de custo diz o que acontece com o que foi feito', () =>
    assert.match(textOf('Teto de custo (US$)').replace(/\s+/g, ' '), /ao passar deste valor, a execução para e o que foi feito fica guardado\./));

  it('sem a explicação, dá erro em vez de perguntar sem ela', () =>
    assert.throws(() => explain({ where: ['novo'], name: 'Novo' }), /Novo/));

  it('é a mesma no --full e no tvk config', () => {
    const answers = [
      '', '', '', 'n', '', '', '', '', // name to the lists of the environment
      ...Array(QUESTIONS.length).fill(''),
    ];
    init(NEXT, answers, ({ output }) => {
      assert.deepEqual(askedIn(output), QUESTIONS.map(({ name }) => name), output);
    }, ['--full']);
    withProject({ ...NEXT, 'torvik.config.json': JSON.stringify(CONFIG) }, (project) => {
      for (const { name } of QUESTIONS)
        assert.deepEqual(askedIn(project.vik(['config'], [numberOf(name)]).output), [name]);
    });
  });
});

describe('resumo', () => {
  it('separa os itens em três grupos, e os descobertos trazem a origem', () =>
    init(UNKNOWN_ARCHITECTURE, ['', '2', '', 'n'], ({ output }) => {
      const [summary] = summariesIn(output);
      assert.deepEqual(Object.keys(summary), GROUPS);
      const items = Object.values(summary).flatMap((group) => Object.keys(group));
      assert.deepEqual(items.toSorted(), QUESTIONS.map(({ name }) => name).toSorted());
      assert.deepEqual(summary['Descobri'], {
        'Tipo do projeto': 'NestJS, pelo package.json',
        'Dados pessoais': 'sim (email), pelo prisma/schema.prisma',
        Checagens: 'lint, testes, pelo package.json',
        Preparação: 'docker compose up -d --wait, pelo compose.yaml',
        Roadmap: 'docs/plano/roadmap.md',
        'Branch base': 'main, pelo Git',
      });
      assert.deepEqual(summary['Você respondeu'], { 'Nome do projeto': 'Loja', Arquitetura: 'Use cases com repositório abstrato' });
      assert.equal(summary['Padrão']['Tentativas por fase'], '3');
    }));

  it('corrige um item pelo número: ele muda de grupo, e os outros ficam iguais', () =>
    init(KNOWN, ['', numberOf('Checagens'), '1', '', '', 'n'], ({ code, output, project }) => {
      assert.equal(code, 0, output);
      const [before, after] = summariesIn(output);
      assert.equal(after['Você respondeu'].Checagens, 'lint');
      delete before['Descobri'].Checagens;
      delete after['Você respondeu'].Checagens;
      assert.deepEqual(after, before);
      assert.deepEqual(project.config().checks.map(({ name }) => name), ['lint']);
      assert.equal(project.config().architecture, 'use-cases');
    }));

  it('um item do grupo Padrão também pode ser corrigido', () =>
    init(KNOWN, ['', numberOf('Tentativas por fase'), '5', '', 'n'], ({ output, project }) => {
      const after = summariesIn(output)[1];
      assert.equal(after['Você respondeu']['Tentativas por fase'], '5');
      assert.ok(!('Tentativas por fase' in after['Padrão']));
      assert.deepEqual(project.config().limits, { attempts: 5 });
    }));

  it('trocar o modelo do agy no resumo atualiza o esforço padrão exibido', () =>
    init(KNOWN, ['', numberOf('Agy que implementa'), 'gemini-4-carbon', '', 'n'], ({ code, output, project }) => {
      assert.equal(code, 0, output);
      const [before, after] = summariesIn(output);
      assert.equal(before['Padrão']['Esforço agy (impl.)'], 'medium');
      assert.equal(after['Você respondeu']['Agy que implementa'], 'gemini-4-carbon');
      assert.equal(after['Padrão']['Esforço agy (impl.)'], 'Padrão do modelo');
      assert.deepEqual(project.config().providers, { agy: { implement: { model: 'gemini-4-carbon' } } });
    }));

  it('trocar o tipo pergunta de novo a arquitetura que era do outro', () =>
    init(KNOWN, ['', numberOf('Tipo do projeto'), '2', '3', '', 'n'], ({ code, output, project }) => {
      assert.equal(code, 0, output);
      assert.match(output, /A arquitetura escolhida não é de Next\.js/);
      assert.equal(project.config().preset, 'nextjs');
      assert.equal(project.config().architecture, 'layers');
    }));

  it('trocar o tipo para Outro retira a arquitetura', () =>
    init(KNOWN, ['', numberOf('Tipo do projeto'), '4', '', 'n'], ({ code, output, project }) => {
      assert.equal(code, 0, output);
      assert.equal(project.config().preset, 'other');
      assert.ok(!('architecture' in project.config()));
      assert.ok('Arquitetura' in summariesIn(output)[1]['Padrão']);
    }));

  it('resposta inválida repete a pergunta e diz o que é aceito', () =>
    init(KNOWN, ['', '99', '0', 'talvez', numberOf('Tentativas por fase'), 'x', '2', '', 'n'], ({ code, output, project }) => {
      assert.equal(code, 0, output);
      assert.equal(output.match(new RegExp(`Responda s, n ou um número de 1 a ${QUESTIONS.length}\\.`, 'g')).length, 3);
      assert.match(output, /limits\.attempts: informe um número inteiro a partir de 1/);
      assert.equal(project.config().limits.attempts, 2);
    }));
});

describe('desistir não grava nada', () => {
  const steps = ['', numberOf('Checagens'), '1', ''];
  for (let count = 0; count <= steps.length; count += 1)
    it(`depois de ${count} respostas, com a correção no meio`, () =>
      init(KNOWN, steps.slice(0, count), ({ code, output, project }) => {
        assert.equal(code, 1, output);
        assert.match(output, /Nada foi gravado/);
        assert.equal(project.git('status', '--porcelain'), '');
      }));

  const hasScript = spawnSync('script', ['--version']).status === 0;
  it('Ctrl+C na correção, em um terminal de verdade', { skip: !hasScript && 'sem o comando script' }, async () => {
    const project = createProject(KNOWN);
    try {
      const vik = path.join(ROOT, 'bin/torvik.mjs');
      const env = { ...process.env, HOME: project.home, TERM: 'xterm', RALPH_NOTIFY_CMD: '' };
      const child = spawn('script', ['-qec', `"${process.execPath}" "${vik}" init`, '/dev/null'], { cwd: project.dir, env });
      let output = '';
      let isClosed = false;
      child.stdout.on('data', (data) => (output += data));
      child.on('close', () => (isClosed = true));
      const see = (text) => until(() => output.includes(text), `"${text}" em:\n${output}`);
      await see('[Loja]');
      child.stdin.write('\r');
      await see('Gravar?');
      child.stdin.write(`${numberOf('Checagens')}\r`);
      await see('Números das que devem rodar');
      child.stdin.write('\x03');
      await until(() => isClosed, 'fechar');
      assert.match(output, /Nada foi gravado/);
      assert.equal(project.git('status', '--porcelain'), '');
    } finally {
      project.remove();
    }
  });
});
