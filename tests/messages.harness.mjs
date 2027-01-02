// What each notification says: the status, the lines and what to do.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { openDatabase } from '../core/database.mjs';
import { EVENT_TYPES, findEventErrors } from '../core/event-format.mjs';
import { compose, dateOf, lateNotice, shortReason, timeOf } from '../core/messages.mjs';
import { phases } from './loop-support.mjs';
import { roadmapOf } from './roadmap-support.mjs';
import { createRepository } from './support.mjs';
import { openWebhook } from './webhook-support.mjs';

const HOUR = 3_600_000;
const MINUTE = 60_000;
/** Noon: a few minutes later is still today. */
const NOON = new Date().setHours(12, 0, 0, 0);
const FEATURE = { name: 'Formulário de contato', number: 1, total: 11 };
const PHASE = { number: 2, total: 4, title: 'Cabeçalho flutuante' };
const LINK = 'https://github.com/usuario/projeto/pull/12';

/** As the template of the document, without the marks of each channel. */
const render = ({ status, lines, action, delay }) =>
  [
    `${status.symbol} ${status.text}`,
    ...(delay ? [delay] : []),
    ...lines.map(({ symbol, label, value }) => (label ? `${symbol} ${label}: ${value}` : value)),
    ...(action ? [`👉 ${action}`] : []),
  ].join('\n');
const textOf = (type, facts) => render(compose(type, facts));

describe('template', () => {
  const failed = { feature: FEATURE, phase: PHASE, attempt: { number: 3, max: 3 }, until: NOON, reason: 'revisão reprovada: o menu não fecha com Esc' };
  for (const [name, type, facts, expected] of [
    [
      'fase concluída',
      'phase.completed',
      { feature: FEATURE, phase: PHASE, attempt: { number: 2, max: 3 }, durationMs: 33 * MINUTE, costUsd: 7 },
      `✅ Fase concluída
📋 Funcionalidade: 1/11 · Formulário de contato
🧩 Fase: 2/4 · Cabeçalho flutuante
🔁 Tentativa: 2 de 3
⏱️ Nesta fase: 33 min · 💰 US$ 7,00`,
    ],
    [
      'funcionalidade concluída',
      'feature.completed',
      { feature: FEATURE, phases: { done: 4, total: 4 }, durationMs: 108 * MINUTE, costUsd: 15.2, link: LINK },
      `📦 Funcionalidade concluída
📋 Funcionalidade: 1/11 · Formulário de contato
🧩 Fases: 4 de 4
⏱️ Na funcionalidade: 1 h 48 min · 💰 US$ 15,20
🔗 PR: ${LINK}`,
    ],
    [
      'aguardando cota',
      'quota.waiting',
      { feature: FEATURE, phase: PHASE, attempt: { number: 1, max: 3 }, until: NOON, durationMs: MINUTE, costUsd: 1 },
      `⏳ Aguardando cota até 12:00
📋 Funcionalidade: 1/11 · Formulário de contato
🧩 Fase: 2/4 · Cabeçalho flutuante
👉 Continua sozinho depois disso.`,
    ],
    [
      'aguardando você, por falha',
      'answer.waiting',
      { ...failed, kind: 'failure' },
      `❓ Aguardando você até 12:00
📋 Funcionalidade: 1/11 · Formulário de contato
🧩 Fase: 2/4 · Cabeçalho flutuante
🔁 Tentativa: 3 de 3
⚠️ Motivo: revisão reprovada: o menu não fecha com Esc
👉 Responda em \`tvk watch\`. Sem resposta, segue para a próxima.`,
    ],
    [
      'aguardando você, por aprovação',
      'answer.waiting',
      { ...failed, kind: 'approval' },
      `❓ Aguardando a sua aprovação até 12:00
📋 Funcionalidade: 1/11 · Formulário de contato
👉 Aprove o documento de fases ou responda em \`tvk watch\`. Sem resposta, segue para a próxima.`,
    ],
    [
      'execução concluída',
      'run.completed',
      { message: 'x', delivered: { done: 11, total: 11 }, durationMs: 9 * HOUR + 20 * MINUTE, costUsd: 82.4 },
      `🏁 Execução concluída
📊 Entregues: 11 de 11
⏱️ Na execução: 9 h 20 min · 💰 US$ 82,40`,
    ],
    [
      'execução parada',
      'run.failed',
      { feature: FEATURE, phase: PHASE, reason: 'npm test falhou', delivered: { done: 0, total: 11 }, durationMs: 130 * MINUTE, costUsd: 18.4 },
      `❌ Execução parada
📋 Funcionalidade: 1/11 · Formulário de contato
🧩 Fase: 2/4 · Cabeçalho flutuante
⚠️ Motivo: npm test falhou
📊 Entregues: 0 de 11
⏱️ Na execução: 2 h 10 min · 💰 US$ 18,40
👉 Corrija e rode \`tvk run\`: continua de onde parou.`,
    ],
    ['teste', 'test', {}, '🔔 Teste\nOs avisos do Torvik vão chegar aqui.'],
  ])
    it(name, () => assert.equal(textOf(type, facts), expected));

  it('todos os tipos: mesma ordem e mesmo símbolo', () => {
    const facts = { ...failed, message: 'x', phases: { done: 4, total: 4 }, delivered: { done: 1, total: 2 }, durationMs: HOUR, costUsd: 1, link: LINK };
    const order = ['📋', '🧩', '🔁', '⚠️', '📊', '⏱️', '🔗'];
    for (const type of EVENT_TYPES.filter((name) => name !== 'test')) {
      const symbols = compose(type, facts).lines.map(({ symbol }) => symbol);
      assert.deepEqual(symbols, order.filter((symbol) => symbols.includes(symbol)), type);
    }
  });

  it('linha sem dado não aparece', () => {
    const alone = { feature: { ...FEATURE, number: null, total: null }, durationMs: 0, costUsd: 0 };
    assert.equal(textOf('run.completed', alone), '🏁 Execução concluída\n📋 Funcionalidade: Formulário de contato');
    // Time without cost: no session ended.
    assert.match(textOf('run.completed', { ...alone, durationMs: MINUTE }), /Na execução: 1 min$/);
    assert.match(textOf('phase.completed', { ...alone, phase: { ...PHASE, title: '' } }), /Fase: 2\/4$/);
  });

  it('sem roadmap, o comando leva o documento', () =>
    assert.match(textOf('run.failed', { reason: 'x', document: 'docs/fases.md' }), /rode `tvk run docs\/fases\.md`: continua/));

  it('tentada de novo pelo menu: o máximo acompanha a contagem', () =>
    assert.match(textOf('phase.completed', { feature: FEATURE, phase: PHASE, attempt: { number: 4, max: 3 } }), /Tentativa: 4 de 6/));
});

describe('horário, custo e motivo', () => {
  it('hoje mostra só a hora; outro dia leva a data', () => {
    const tomorrow = new Date(NOON);
    tomorrow.setDate(tomorrow.getDate() + 1);
    const date = `${String(tomorrow.getDate()).padStart(2, '0')}/${String(tomorrow.getMonth() + 1).padStart(2, '0')}`;
    assert.equal(timeOf(NOON), '12:00');
    assert.equal(dateOf(tomorrow.getTime()), `${date} às 12:00`);
    assert.equal(compose('quota.waiting', { until: tomorrow.getTime() }).status.text, `Aguardando cota até ${date} às 12:00`);
  });
  it('o atraso sempre leva a data', () => assert.equal(lateNotice(NOON), `Aviso atrasado, de ${dateOf(NOON)}`));

  for (const [name, reason, expected] of [
    ['checagem', 'checagem: npm test falhou', 'npm test falhou'],
    ['duas checagens', 'checagem: npm run lint falhou | checagem: npm test falhou', 'npm run lint falhou, npm test falhou'],
    ['comando com |', 'checagem: npm test | tee log falhou', 'npm test | tee log falhou'],
    ['revisão: só o primeiro problema', 'revisor: Falta validar | revisor: Sem teste', 'revisão reprovada: Falta validar'],
    ['outro', 'não há teste novo', 'não há teste novo'],
  ])
    it(`motivo: ${name}`, () => assert.equal(shortReason(reason), expected));

  it('motivo longo ou com várias linhas: uma linha, até 200 caracteres, sem segredo', () => {
    const [{ value }] = compose('run.failed', { reason: `API_KEY=abc123\nfalhou ${'x'.repeat(300)}` }).lines;
    assert.equal(value.length, 200);
    assert.match(value, /^\[oculto\] falhou x+…$/);
  });
});

describe('formato', () => {
  const [line] = compose('run.failed', { reason: 'x' }).lines;
  const event = { status: { symbol: '❌', text: 'x' }, lines: [line], action: null, delay: null };
  const errorsOf = (changes) =>
    findEventErrors({ ...event, ...changes }).filter((name) => ['status', 'lines', 'action', 'delay'].includes(name));

  it('aceita o que o template monta', () => assert.deepEqual(errorsOf({}), []));
  for (const [name, changes, wrong] of [
    ['status sem símbolo', { status: { text: 'x' } }, 'status'],
    ['linha com campo desconhecido', { lines: [{ ...line, extra: 1 }] }, 'lines'],
    ['linha sem valor', { lines: [{ ...line, value: '' }] }, 'lines'],
    ['linhas fora de uma lista', { lines: 'x' }, 'lines'],
    ['ação que não é texto', { action: 1 }, 'action'],
    ['atraso que não é texto', { delay: 1 }, 'delay'],
  ])
    it(`recusa ${name}`, () => assert.deepEqual(errorsOf(changes), [wrong]));
});

async function withProject(files, check) {
  const webhook = await openWebhook();
  const repository = createRepository(files);
  try {
    await check(repository, webhook);
  } finally {
    repository.remove();
  }
}
/** The start has its own tests, in run-start.harness.mjs. */
const received = (webhook) => webhook.received().map(({ body }) => body).filter(({ type }) => type !== 'run.started');
const lineOf = ({ lines }, wanted) => lines.find(({ label }) => label === wanted)?.value;
const labels = ({ lines }) => lines.map(({ label }) => label);
const DOC = '.harness/phases.md';
const TWO_PHASES = { [DOC]: '# Fases: contato\n\n## Fase 1: tela\n\n| 1.1 A | t |\n\n## Fase 2: envio\n\n| 2.1 B | t |\n' };

describe('avisos de uma execução', () => {
  it('roadmap: posição, fases e entregues, no formato', () =>
    withProject(roadmapOf([['alfa', '—'], ['beta', '1']]), (repository, webhook) => {
      const { code, output } = repository.roadmap(webhook.env);
      assert.equal(code, 0, output);
      const events = received(webhook);
      for (const event of events) assert.deepEqual(findEventErrors(event), []);
      const [alpha, , end] = events;
      assert.deepEqual(labels(alpha), ['Funcionalidade', 'Fases', 'Na funcionalidade']);
      assert.equal(lineOf(alpha, 'Funcionalidade'), '1/2 · Alfa');
      assert.equal(lineOf(alpha, 'Fases'), '1 de 1');
      assert.match(lineOf(alpha, 'Na funcionalidade'), / · 💰 US\$ 0,75$/);
      assert.deepEqual(labels(end), ['Entregues', 'Na execução']);
      assert.equal(lineOf(end, 'Entregues'), '2 de 2');
      // The current workflow reads these two.
      assert.equal(end.title, 'Roadmap concluído: 2 funcionalidades');
      assert.match(end.details, /^US\$ 1,50 · /);
    }));

  it('sem roadmap: nem posição nem entregues, mesmo se a funcionalidade já esteve em um', () =>
    withProject(TWO_PHASES, (repository, webhook) => {
      assert.equal(repository.loop().code, 0);
      const db = openDatabase(repository.database);
      db.exec('UPDATE features SET position = 1');
      db.close();
      repository.git('switch', '-q', 'main');
      repository.git('branch', '-qD', 'feat/phases');
      const { code, output } = repository.loop(webhook.env);
      assert.equal(code, 0, output);
      const [phase, end] = received(webhook);
      assert.equal(lineOf(phase, 'Funcionalidade'), 'Contato');
      assert.equal(phase.feature.number, null);
      assert.equal(lineOf(phase, 'Fase'), '1/2 · Tela');
      assert.deepEqual(labels(end), ['Funcionalidade', 'Na execução']);
    }));

  it('parada em uma fase: onde, por quê e quantas foram entregues', () =>
    withProject(roadmapOf([['alfa', '—'], ['beta', '1']]), (repository, webhook) => {
      repository.roadmap({ ...webhook.env, FAKE_FAIL: '.harness/specs/fases-beta.md', RALPH_MAX_ATTEMPTS: '1' });
      const end = received(webhook).at(-1);
      assert.equal(end.type, 'run.failed');
      assert.deepEqual(labels(end), ['Funcionalidade', 'Fase', 'Motivo', 'Entregues', 'Na execução']);
      assert.equal(lineOf(end, 'Funcionalidade'), '2/2 · Beta');
      assert.equal(lineOf(end, 'Fase'), '1/1 · Beta');
      assert.equal(lineOf(end, 'Motivo'), 'npm run build falhou');
      assert.equal(lineOf(end, 'Entregues'), '1 de 2');
      assert.match(end.details, /^Beta: a fase 1 falhou 1 vezes/);
      assert.deepEqual([end.feature.name, end.phase.number], ['Beta', 1]);
    }));

  it('sessão encerrada com erro, com código incompleto: a fase e o erro', () =>
    withProject({ ...roadmapOf([['alfa', '—']]), '.gitignore': '.env\n', 'apagar.txt': 'x' }, (repository, webhook) => {
      repository.roadmap({ ...webhook.env, FAKE_MODE: 'half-quota' });
      const end = received(webhook).at(-1);
      assert.deepEqual(labels(end).slice(0, 3), ['Funcionalidade', 'Fase', 'Motivo']);
      assert.match(lineOf(end, 'Motivo'), /^o agente encerrou com erro/);
    }));

  it('retomada: a fase e a funcionalidade somam todas as execuções, e o fim só a atual', async () => {
    const broken = { FAKE_MODE: 'broken', RALPH_MAX_ATTEMPTS: '1' };
    await withProject(TWO_PHASES, (repository, webhook) => {
      assert.equal(repository.loop(broken).code, 1);
      const { code, output } = repository.loop({ ...webhook.env, FAKE_MODE: 'fix-build' });
      assert.equal(code, 0, output);
      const [phase, end] = received(webhook);
      assert.match(lineOf(phase, 'Nesta fase'), /US\$ 1,25$/);
      assert.equal(phase.costUsd, 1.25);
      assert.match(lineOf(end, 'Na execução'), /US\$ 1,50$/);
    });
    await withProject(roadmapOf([['alfa', '—']]), (repository, webhook) => {
      assert.equal(repository.roadmap(broken).code, 1);
      const { code, output } = repository.roadmap({ ...webhook.env, FAKE_MODE: 'fix-build' });
      assert.equal(code, 0, output);
      const [feature, end] = received(webhook);
      assert.match(lineOf(feature, 'Na funcionalidade'), /US\$ 1,25$/);
      assert.ok(end, output);
      assert.match(lineOf(end, 'Na execução'), /US\$ 0,75$/);
    });
  });

  it('mais de uma falha: o motivo diz quais, e o da última', () =>
    withProject(roadmapOf([['alfa', '—'], ['beta', '—']]), (repository, webhook) => {
      repository.roadmap({ ...webhook.env, FAKE_MODE: 'broken', RALPH_MAX_ATTEMPTS: '1' });
      const [question, end] = received(webhook);
      assert.equal(lineOf(question, 'Tentativa'), '1 de 1');
      assert.equal(lineOf(question, 'Motivo'), 'npm run build falhou');
      assert.equal(lineOf(end, 'Funcionalidade'), '2/2 · Beta');
      assert.equal(lineOf(end, 'Motivo'), 'Falharam: Alfa, Beta. Na última: npm run build falhou');
      assert.match(end.details, /^Falharam: Alfa, Beta\./);
    }));

  it('parada antes de uma fase: só o motivo, sem a funcionalidade nem a fase', () =>
    withProject(roadmapOf([['alfa', '—']]), (repository, webhook) => {
      const file = '.harness/specs/fases-alfa.md';
      writeFileSync(path.join(repository.dir, file), repository.read(file).replace('**Status:** aprovada', ''));
      repository.roadmap(webhook.env);
      const [question, end] = received(webhook);
      assert.deepEqual(labels(question), ['Funcionalidade']);
      assert.match(question.status.text, /^Aguardando a sua aprovação até /);
      assert.deepEqual(labels(end).slice(0, 2), ['Motivo', 'Entregues']);
      assert.match(lineOf(end, 'Motivo'), /^Alfa: não está aprovada/);
      assert.deepEqual([end.feature, end.phase], [null, null]);
    }));

  it('documento sozinho parado antes de uma fase', () =>
    withProject(phases(), (repository, webhook) => {
      writeFileSync(path.join(repository.dir, 'solto.txt'), 'x');
      repository.loop(webhook.env);
      const [end] = received(webhook);
      assert.deepEqual(labels(end), ['Motivo', 'Na execução']);
      assert.match(lineOf(end, 'Motivo'), /^Phases: há mudanças não commitadas/);
      assert.match(end.action, /`tvk run \.harness\/phases\.md`/);
    }));

  it('revisão reprovada: o primeiro problema', () =>
    withProject(phases(), (repository, webhook) => {
      // Fails the checks, and then the review.
      repository.loop({ ...webhook.env, FAKE_MODE: 'third-time', RALPH_MAX_ATTEMPTS: '2' });
      assert.equal(lineOf(received(webhook).at(-1), 'Motivo'), 'revisão reprovada: Falta validar o valor');
    }));

  it('atrasado: a linha entra no envio, e um aviso guardado sem os campos novos também sai', () =>
    withProject(TWO_PHASES, (repository, webhook) => {
      repository.loop({ ...webhook.env, RALPH_WEBHOOK_URL: 'http://127.0.0.1:9/' });
      const db = openDatabase(repository.database);
      db.exec(`UPDATE events SET created_at = created_at - ${HOUR};
        UPDATE events SET body = json_remove(body, '$.status', '$.lines', '$.action', '$.delay') WHERE type = 'phase.completed'`);
      db.close();
      repository.vikWith(['notify'], ['1'], webhook.env);
      const [old, end] = received(webhook);
      assert.match(old.details, /^Aviso atrasado, de \d\d\/\d\d às \d\d:\d\d\n/);
      assert.equal(old.lines, undefined);
      assert.match(end.delay, /^Aviso atrasado, de \d\d\/\d\d às \d\d:\d\d$/);
      assert.deepEqual(findEventErrors(end), []);
    }));
});

describe('link do PR', () => {
  /** A remote that accepts the push, and a `gh` that prints this. */
  function withRemote(repository, output) {
    const base = path.dirname(repository.dir);
    execFileSync('git', ['init', '-q', '--bare', path.join(base, 'remote.git')]);
    repository.git('remote', 'add', 'origin', path.join(base, 'remote.git'));
    const bin = path.join(base, 'bin');
    mkdirSync(bin);
    writeFileSync(path.join(bin, 'gh'), `#!/usr/bin/env bash\nprintf '%s\\n' '${output}'\n`);
    chmodSync(path.join(bin, 'gh'), 0o755);
    return { PATH: `${bin}:${process.env.PATH}`, RALPH_OPEN_PR: '1' };
  }

  it('roadmap: na funcionalidade, e não no fim', () =>
    withProject(roadmapOf([['alfa', '—']]), (repository, webhook) => {
      const { code, output } = repository.roadmap({ ...webhook.env, ...withRemote(repository, LINK) });
      assert.equal(code, 0, output);
      assert.ok(output.includes(LINK), output);
      const [feature, end] = received(webhook);
      assert.equal(lineOf(feature, 'PR'), LINK);
      assert.equal(lineOf(end, 'PR'), undefined);
    }));

  it('sem roadmap: no fim', () =>
    withProject(phases(), (repository, webhook) => {
      repository.loop({ ...webhook.env, ...withRemote(repository, LINK) });
      assert.equal(lineOf(received(webhook).at(-1), 'PR'), LINK);
    }));

  it('sem conseguir o link, o aviso sai sem ele', () =>
    withProject(phases(), (repository, webhook) => {
      const { code, output } = repository.loop({ ...webhook.env, ...withRemote(repository, 'aberto') });
      assert.equal(code, 0, output);
      const end = received(webhook).at(-1);
      assert.equal(end.type, 'run.completed');
      assert.deepEqual(labels(end), ['Funcionalidade', 'Na execução']);
    }));
});
