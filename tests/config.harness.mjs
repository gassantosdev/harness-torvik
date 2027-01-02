import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { parseConfig, toEnvironment } from '../core/config.mjs';
import { phases } from './loop-support.mjs';
import { CONFIG, ROOT, withRepository } from './support.mjs';

const parse = (changes) => parseConfig(JSON.stringify({ ...CONFIG, ...changes }));

/** [case, changes to a valid configuration, expected message] */
const INVALID = [
  ['campo obrigatório ausente', { checks: undefined }, 'checks: campo obrigatório ausente'],
  ['campo ausente dentro de lista', { checks: [{ name: 'lint' }] }, 'checks[0].run: campo obrigatório ausente'],
  ['tipo errado', { limits: { attempts: '3' } }, 'limits.attempts: esperado número, veio texto'],
  ['objeto no lugar de lista', { checks: {} }, 'checks: esperado lista, veio objeto'],
  ['null no lugar de objeto', { git: null }, 'git: esperado objeto, veio null'],
  ['campo desconhecido', { git: { bse: 'main' } }, 'git.bse: campo desconhecido'],
  ['nome herdado de objeto', { limits: { constructor: 1 } }, 'limits.constructor: campo desconhecido'],
  ['nome vazio', { name: '' }, 'name: informe um texto de uma linha'],
  ['nome só com espaços', { name: '  ' }, 'name: informe um texto de uma linha'],
  ['nome com mais de uma linha', { name: 'Síndico\nIA' }, 'name: informe um texto de uma linha'],
  ['preset desconhecido', { preset: 'django' }, 'preset: use nestjs, nextjs, vite ou other'],
  ['arquitetura desconhecida', { architecture: 'mvc' }, 'architecture: use um nome da lista'],
  ['arquitetura fora do projeto', { architecture: '../a.md' }, 'architecture: use um nome da lista'],
  ['when desconhecido', { checks: [{ name: 'a', run: 'a', when: 'sempre' }] }, 'checks[0].when: use last-phase'],
  ['checagem repetida', { checks: [{ name: 'a', run: 'a' }, { name: 'a', run: 'b' }] }, 'checks[1].name: nome repetido: a'],
  ['checagem com nome reservado', { checks: [{ name: 'revisor', run: 'a' }] }, 'checks[0].name: nome reservado ao harness: revisor'],
  ['duração inválida', { limits: { timeout: '30' } }, 'limits.timeout: use um número seguido de s, m ou h'],
  ['zero tentativas', { limits: { attempts: 0 } }, 'limits.attempts: informe um número inteiro a partir de 1'],
  ['custo zero', { limits: { maxCostUsd: 0 } }, 'limits.maxCostUsd: informe um número maior que zero'],
  ['uso acima de 1', { onQuota: { pauseAt: 95 } }, 'onQuota.pauseAt: informe um número maior que 0 e até 1'],
  ['branch sem {feature}', { git: { branch: 'feat/x' } }, 'git.branch: informe um nome sem espaços, com {feature}'],
  ['roadmap fora do projeto', { tasks: { roadmap: '../roadmap.md' } }, 'tasks.roadmap: informe um caminho relativo'],
  ['modelo que parece opção', { models: { review: '--x' } }, 'models.review: informe um valor sem espaços'],
  ['variável com valor', { protect: { blankEnv: ['A=1'] } }, 'protect.blankEnv[0]: informe o nome de uma variável'],
  ['caminho protegido com *', { protect: { paths: ['infra/**'] } }, 'protect.paths[0]: informe a pasta ou o arquivo, sem *'],
  ['comando proibido composto', { protect: { commands: ['a && b'] } }, 'protect.commands[0]: informe um comando simples'],
  ['sem versão', { version: undefined }, 'version: campo obrigatório ausente'],
  ['versão de outro tipo', { version: '1' }, 'version: esperado um número inteiro'],
  ['versão mais nova', { version: 2 }, 'Atualize o Torvik'],
];

describe('torvik.config.json', () => {
  for (const [name, changes, message] of INVALID)
    it(`recusa: ${name}`, () =>
      assert.throws(
        () => parse(changes),
        (error) => error.message.includes(message) || assert.fail(error.message),
      ));

  it('mostra todos os erros de uma vez', () =>
    assert.throws(
      () => parse({ preset: 1, setup: 'x' }),
      (error) => error.message.split('\n').length === 3,
    ));
  it('de versão desconhecida, só fala da versão', () =>
    assert.throws(
      () => parse({ version: 2, preset: 1 }),
      (error) => !error.message.includes('preset'),
    ));
  it('recusa JSON inválido e o que não é objeto', () => {
    assert.throws(() => parseConfig('{"version": 1,}'), /não é um JSON válido/);
    assert.throws(() => parseConfig('[]'), /esperado objeto, veio lista/);
    assert.throws(() => parseConfig('null'), /esperado objeto, veio null/);
  });

  it('o exemplo da documentação é válido', () => {
    const document = readFileSync(path.join(ROOT, 'docs/configuracao-e-banco.md'), 'utf8');
    const example = document.match(/```json\n([\s\S]*?)```/)[1];
    const config = parseConfig(example);
    assert.equal(config.checks.length, 3);
    // The example shows the defaults, apart from the lists.
    const { tasks, git, models, limits, onFailure, onQuota } = parse({ tasks: undefined, onFailure: undefined });
    assert.deepEqual(
      { tasks, git, models, limits, onFailure, onQuota },
      {
        tasks: config.tasks,
        git: config.git,
        models: config.models,
        limits: config.limits,
        onFailure: config.onFailure,
        onQuota: config.onQuota,
      },
    );
  });
  it('o nome do projeto é opcional', () => {
    assert.equal(parse({ name: 'Síndico IA' }).name, 'Síndico IA');
    assert.equal(parse({}).name, undefined);
  });
  it('completa um grupo parcial sem perder os outros valores', () =>
    assert.deepEqual(parse({ limits: { attempts: 5 } }).limits, {
      attempts: 5,
      timeout: '30m',
      maxCostUsd: null,
    }));
  it('a variável do terminal vence o arquivo, e custo vazio é sem teto', () => {
    const config = parse({ models: { implement: 'opus' }, limits: { maxCostUsd: 5 } });
    assert.equal(toEnvironment(config, {}).RALPH_MODEL, 'opus');
    assert.equal(toEnvironment(config, {}).RALPH_MAX_COST, '5');
    const env = toEnvironment(config, { RALPH_MODEL: 'haiku', RALPH_MAX_COST: '' });
    assert.equal(env.RALPH_MODEL, 'haiku');
    assert.equal(env.RALPH_MAX_COST, '');
  });
});

describe('o loop com a configuração', () => {
  const withConfig = (changes) => ({
    ...phases(),
    'torvik.config.json': JSON.stringify({ ...CONFIG, ...changes }),
  });

  it('usa modelo e tentativas do arquivo', () =>
    withRepository(
      withConfig({ models: { implement: 'haiku' }, limits: { attempts: 2 } }),
      (repository) => {
        const { output } = repository.loop({ FAKE_MODE: 'broken' });
        assert.ok(output.includes('falhou 2 vezes'), output);
        const args = repository.agentArgs();
        assert.equal(args[args.indexOf('--model') + 1], 'haiku');
      },
    ));
  it('usa a branch base do arquivo', () =>
    withRepository(withConfig({ git: { base: 'develop' } }), (repository) => {
      repository.git('switch', '-qc', 'develop');
      const { code, output } = repository.loop();
      assert.equal(code, 0, output);
      assert.ok(output.includes('a partir de develop'), output);
    }));
  it('com openPr, tenta o push no fim', () =>
    withRepository(withConfig({ git: { openPr: true } }), (repository) => {
      const { code, output } = repository.loop();
      assert.equal(code, 1);
      assert.ok(output.includes('o push falhou'), output);
      assert.equal(repository.commits(), 1);
    }));
  it('o menu mostra os valores do arquivo e recusa um arquivo com erro', () => {
    withRepository(withConfig({ limits: { attempts: 7 }, git: { openPr: true } }), (repository) => {
      const { output } = repository.menu('.harness/phases.md\ns\nn\n');
      assert.match(output, /Tentativas por fase +7/);
      assert.match(output, /push e abrir PR no fim +s/);
      assert.ok(output.includes('Nada foi executado'), output);
    });
    withRepository(withConfig({ version: 2 }), (repository) => {
      const { code, output } = repository.menu('');
      assert.equal(code, 1);
      assert.ok(output.includes('Atualize o Torvik'), output);
    });
  });
  it('com erro, loop e roadmap param antes de chamar o agente', () =>
    withRepository(withConfig({ preset: 'django' }), (repository) => {
      for (const { code, output } of [repository.loop(), repository.roadmap()]) {
        assert.notEqual(code, 0);
        assert.ok(output.includes('preset: use nestjs, nextjs, vite ou other'), output);
      }
      assert.equal(repository.agentRuns(), 0);
      assert.equal(repository.branch(), 'main');
    }));
  it('sem o arquivo, diz o que falta', () =>
    withRepository(phases(), (repository) => {
      repository.git('rm', '-q', 'torvik.config.json');
      repository.git('commit', '-qm', 'sem configuração');
      const { code, output } = repository.loop();
      assert.notEqual(code, 0);
      assert.ok(output.includes('falta o torvik.config.json'), output);
    }));
});
