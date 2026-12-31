// The readable names of the project, the feature and the phase, apart from
// the names of files and branches.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { parseConfig } from '../core/config.mjs';
import { titleOf } from '../core/document.mjs';
import { projectNameOf } from '../core/names.mjs';
import { PanelMenu } from '../core/panel-menu.mjs';
import { refineInstructions } from '../core/refine.mjs';
import { phases } from './loop-support.mjs';
import { branches, roadmapOf } from './roadmap-support.mjs';
import { CONFIG, createRepository } from './support.mjs';
import { openWebhook } from './webhook-support.mjs';

const CONTACT = '.harness/specs/fases-contato.md';
const contactDocument = (heading) => `${heading}## Fase 1: tela da API\n\n| 1.1 Exemplo | teste |\n`;

async function withProject(files, check) {
  const webhook = await openWebhook();
  const repository = createRepository(files);
  try {
    await check(repository, webhook);
  } finally {
    repository.remove();
  }
}
const bodies = (webhook) => webhook.received().map(({ body }) => body);
const withName = (name) => ({ 'torvik.config.json': JSON.stringify({ ...CONFIG, name }) });

describe('nome da funcionalidade', () => {
  function titleIn(file, text, asked = file) {
    const root = mkdtempSync(path.join(tmpdir(), 'harness-test-'));
    try {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(path.join(root, file), text);
      return titleOf(asked, root);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }

  for (const [name, text, expected] of [
    ['título, com inicial maiúscula', '# Fases: contato por formulário\n', 'Contato por formulário'],
    ['o resto do título fica como está', '# Fases: área da API do iFood\n', 'Área da API do iFood'],
    ['sem o prefixo', '# Área do morador\n', 'Área do morador'],
    ['sem título', '## Fase 1: tela\n', 'Area do morador'],
    ['título vazio', '# Fases:\n\n## Fase 1: tela\n', 'Area do morador'],
    ['um # depois da primeira fase não é título', '## Fase 1: tela\n\n```bash\n# instala\n```\n', 'Area do morador'],
  ])
    it(name, () => assert.equal(titleIn('specs/fases-area-do-morador.md', text), expected));

  it('acha o título do documento já entregue, pelo caminho antigo ou pelo novo', () => {
    const archived = 'specs/entregas/area-do-morador/fases.md';
    for (const asked of [archived, 'specs/fases-area-do-morador.md'])
      assert.equal(titleIn(archived, '# Fases: portal do morador\n', asked), 'Portal do morador');
    assert.equal(titleIn(archived, 'x\n', archived), 'Area do morador');
  });
  it('sem o documento, usa o nome do arquivo', () =>
    assert.equal(titleIn('outro.md', 'x\n', 'specs/fases-area-do-morador.md'), 'Area do morador'));
});

describe('nome do projeto', () => {
  it('o da configuração, ou o da pasta', () => {
    assert.equal(projectNameOf({ name: 'Síndico IA' }, '/apps/sindico-ia'), 'Síndico IA');
    assert.equal(projectNameOf({}, '/apps/sindico-ia'), 'Sindico IA');
    assert.equal(projectNameOf({}, '/apps/api-de-vendas'), 'API de vendas');
    // Only whole words are acronyms.
    assert.equal(projectNameOf({}, '/apps/iate-clube'), 'Iate clube');
    assert.equal(projectNameOf({ name: null }, '/apps/harness_torvik'), 'Harness torvik');
  });
});

describe('nomes nos avisos', () => {
  const ROADMAP = roadmapOf([['contato', '—'], ['login', '—']]);

  it('roadmap: título do documento e nome do projeto, sem mudar a branch', () =>
    withProject({ ...ROADMAP, ...withName('Síndico IA'), [CONTACT]: contactDocument('# Fases: contato por formulário\n\n') }, (repository, webhook) => {
      const { code, output } = repository.roadmap(webhook.env);
      assert.equal(code, 0, output);
      const [, contact, login] = bodies(webhook);
      assert.equal(contact.feature.name, 'Contato por formulário');
      assert.equal(contact.title, 'Contato por formulário entregue (1 de 2)');
      assert.equal(login.feature.name, 'Login');
      for (const { project, source } of bodies(webhook)) assert.deepEqual([project, source], ['Síndico IA', 'Síndico IA']);
      assert.deepEqual(branches(repository), ['feat/contato', 'feat/login', 'main']);
    }));

  it('falha: a fase com inicial maiúscula, e o motivo do fim com o nome de leitura', () =>
    withProject({ ...ROADMAP, [CONTACT]: contactDocument('# Fases: contato por formulário\n\n') }, (repository, webhook) => {
      repository.roadmap({ ...webhook.env, FAKE_MODE: 'red-odd', RALPH_MAX_ATTEMPTS: '1' });
      const question = bodies(webhook)[1];
      assert.equal(question.type, 'answer.waiting');
      assert.equal(question.phase.title, 'Tela da API');
      assert.equal(question.feature.name, 'Contato por formulário');
      assert.match(bodies(webhook).at(-1).details, /^Contato por formulário: a fase 1 falhou/);
    }));

  const ALONE = { '.harness/phases.md': contactDocument('# Fases: contato por formulário\n\n') };
  it('documento sozinho que falhou: o motivo leva o título', () =>
    withProject(ALONE, (repository, webhook) => {
      repository.loop({ ...webhook.env, FAKE_MODE: 'broken', RALPH_MAX_ATTEMPTS: '1' });
      assert.match(bodies(webhook).at(-1).details, /^Contato por formulário: /);
    }));
  it('documento sozinho entregue: o fim leva o título', () =>
    withProject(ALONE, (repository, webhook) => {
      repository.loop(webhook.env);
      assert.equal(bodies(webhook).at(-1).title, 'Contato por formulário entregue');
      // The folder of the test is "repository".
      assert.equal(bodies(webhook).at(-1).project, 'Repository');
    }));

  it('o teste do tvk notify leva o mesmo nome', () =>
    withProject({ ...phases(), ...withName('Síndico IA') }, (repository, webhook) => {
      const { code, output } = repository.vikWith(['notify'], ['2', '1', '123456789012345678', '1', 's', '1'], webhook.env);
      assert.equal(code, 0, output);
      const [{ type, project, source }] = bodies(webhook);
      assert.deepEqual([type, project, source], ['test', 'Síndico IA', 'Síndico IA']);
    }));
});

describe('nomes no terminal e no painel', () => {
  const FILES = { ...roadmapOf([['contato', '—'], ['login', '—']]), [CONTACT]: contactDocument('# Fases: contato por formulário\n\n') };

  it('roadmap entregue: log, situação e painel usam o título, e as branches o nome do arquivo', () =>
    withProject(FILES, (repository) => {
      const { code, output } = repository.roadmap();
      assert.equal(code, 0, output);
      assert.match(output, /1\/2 Contato por formulário: a partir de main/);
      assert.match(repository.status(), /1 {2}Contato por formulário +entregue em feat\/contato\n +2 {2}Login +entregue em feat\/login/);
      assert.match(repository.panel(), /✅ {2}1 {2}Contato por formulário/);
    }));

  it('falha: o painel usa o título de cada uma', () =>
    withProject(FILES, (repository) => {
      repository.roadmap({ FAKE_MODE: 'red', RALPH_MAX_ATTEMPTS: '1' });
      const panel = repository.panel();
      assert.match(panel, /❌ Falharam: Contato por formulário, Login\./);
      assert.match(panel, /1 {2}Contato por formulário: a fase 1 falhou/);
    }));

  it('documento sozinho: o painel usa o título da funcionalidade e o da fase', () =>
    withProject({ '.harness/phases.md': contactDocument('# Fases: contato por formulário\n\n') }, (repository) => {
      repository.loop();
      assert.match(repository.panel(), /Funcionalidade +1\/1 · Contato por formulário\n.*Fase +1\/1 · Tela da API/);
    }));

  it('menu do fim: mostra o título e responde com o nome do arquivo', () => {
    const menu = new PanelMenu();
    const failures = [{ name: 'contato', title: 'Contato por formulário' }, { name: 'login', title: 'Login' }];
    assert.deepEqual(menu.endLines(failures, 100).slice(1, 3), ['[1] Contato por formulário', '[2] Login']);
    const names = failures.map(({ name }) => name);
    menu.press('1', { kind: 'end', names });
    assert.equal(menu.endLines(failures, 100)[0], 'Tentar Contato por formulário de novo:');
    assert.deepEqual(menu.press('c', { kind: 'end', names }), { action: 'continue', name: 'contato' });
  });
});

describe('modelo do tvk refine', () => {
  const text = refineInstructions(parseConfig(JSON.stringify(CONFIG)));

  it('pede título formal, com exemplo', () =>
    assert.match(text, /título formal[^\n]*"Formulário de contato"[^\n]*"contato por formulário"/i));
});
