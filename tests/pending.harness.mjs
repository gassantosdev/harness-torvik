// What depends on the user, listed before a run: the same in `tvk run`, `tvk doctor` and `tvk init`.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { readBeforeStarting } from '../core/pending.mjs';
import { docOf, draftOf, fakeTools, FOUR, hasStarted, pendingFiles, withPending } from './pending-support.mjs';
import { manifest, withProject } from './project-support.mjs';
import { roadmapOf } from './roadmap-support.mjs';
import { CONFIG } from './support.mjs';

const ALFA = [['alfa', '—']];
const LOGGED_OUT = { gh: 'echo "run: gh auth login" >&2; exit 4' };
const configOf = (changes) => ({ 'torvik.config.json': JSON.stringify({ ...CONFIG, ...changes }) });
/** The lines under each title, without the notes, which are only for the doctor. */
const listOf = (output) => output.slice(output.search(/⛔|⚠️|ℹ️/)).split(/\n(?:Observações|\d+ problema|Nada para|Sem terminal|A execução|✅|\n)/)[0].trim();
const under = (output, title) => output.split(new RegExp(`^${title}.*$`, 'm'))[1]?.split(/^\S/m)[0] ?? '';

describe('a lista', () => {
  it('uma pendência de cada tipo, no grupo certo e com o que fazer', () =>
    withPending(
      {
        ...pendingFiles(FOUR, { drafts: ['beta'], before: '- Criar a conta no Stripe' }),
        ...configOf({ git: { openPr: true } }),
        '.env.example': '# comentário\nSTRIPE_KEY=valor-de-exemplo\nexport PORT=3000\n',
        '.env': 'PORT=4000\nSTRIPE_KEY=\n',
      },
      (repository) => {
        repository.git('remote', 'add', 'origin', 'https://example.com/x.git');
        const env = fakeTools(repository, LOGGED_OUT);
        const run = repository.vik(['run'], env);
        assert.equal(run.code, 1, run.output);
        assert.match(under(run.output, '⛔'), /GitHub.*`gh auth login`/);
        assert.match(under(run.output, '⚠️'), /Beta.*fases-beta\.md.*Gama/);
        const toCheck = under(run.output, 'ℹ️');
        assert.match(toCheck, /STRIPE_KEY/);
        assert.match(toCheck, /Antes de começar: Criar a conta no Stripe/);
        assert.doesNotMatch(run.output, /PORT|valor-de-exemplo|4000|Nada disto/);
        assert.ok(!hasStarted(repository));
        const doctor = repository.vik(['doctor'], env);
        assert.equal(doctor.code, 1);
        assert.equal(listOf(doctor.output), listOf(run.output));
      },
    ));

  it('o tvk init mostra a mesma lista, sem perguntar', () => {
    const files = Object.fromEntries(
      Object.entries(pendingFiles([['alfa', '—'], ['beta', '—']], { drafts: ['beta'], before: 'Criar a conta no Stripe.' })).map(([file, text]) => [
        file.replace('.harness/', 'docs/'),
        file.endsWith('alfa.md') ? text.replace('\n\n', '\n\n**Status:** aprovada\n\n') : text,
      ]),
    );
    withProject({ 'package.json': manifest({ lint: 'true' }, { next: '^16' }), ...files }, (project) => {
      const init = project.vik(['init'], ['', '', 'n', '', 'n']);
      assert.equal(init.code, 0, init.output);
      assert.match(under(init.output, '⚠️'), /Beta/);
      assert.match(under(init.output, 'ℹ️'), /Stripe/);
      assert.equal(listOf(project.vik(['doctor']).output), listOf(init.output));
      assert.doesNotMatch(init.output, /Conferir de novo|Já conferiu/);
    });
  });

  it('as observações do doctor não aparecem no run, que começa direto', () =>
    withPending(roadmapOf(ALFA), (repository) => {
      assert.match(repository.vik(['doctor']).output, /Observações[\s\S]*dependências não estão instaladas/);
      const { code, output } = repository.vik(['run']);
      assert.equal(code, 0, output);
      assert.match(output, /^Execução iniciada em segundo plano/);
    }));

  it('sem aprovação, mas já entregue, não é pendência', () =>
    withPending(roadmapOf(ALFA), (repository) => {
      assert.equal(repository.roadmap().code, 0);
      const delivered = '.harness/specs/entregas/alfa/fases.md';
      repository.write(delivered, repository.read(delivered).replace(/^Status:.*$/m, 'Status: x'));
      assert.doesNotMatch(repository.vik(['doctor']).output, /⚠️/);
    }));

  it('itens do "Antes de começar": listas e parágrafos, sem os feitos, o "Nada" nem segredo', () => {
    const read = (text) => readBeforeStarting(`# R\n\n## Antes de começar\n\n${text}\n\n## Outra\n\n- fora\n`);
    assert.deepEqual(read('- um\n  continua\n- [ ] dois\n- [x] feito\n1. três'), ['um continua', 'dois', 'três']);
    assert.deepEqual(read('Criar a conta\ne a chave.\n\nOutra coisa.'), ['Criar a conta e a chave.', 'Outra coisa.']);
    for (const nothing of ['Nada', 'Nada.', '- Nada', 'Nenhum.', '']) assert.deepEqual(read(nothing), []);
    assert.deepEqual(readBeforeStarting('# R\n'), []);
    const [hidden] = read('- Avisar +55 (11) 99999-8888 até 2026-12-31, com API_KEY=abc123');
    assert.doesNotMatch(hidden, /99999|8888|abc123/);
    assert.match(hidden, /2026-12-31/);
  });
});

describe('⛔ não começa', () => {
  const refuses = (files, tools, args, env, expected) =>
    withPending({ ...roadmapOf(ALFA), ...files }, (repository) => {
      repository.git('remote', 'add', 'origin', 'https://example.com/x.git');
      const { code, output } = repository.vik(['run', ...args], { ...fakeTools(repository, tools), ...env });
      assert.equal(code, 1, output);
      assert.match(under(output, '⛔'), expected);
      assert.ok(!hasStarted(repository));
      assert.match(repository.vik(['watch']).output, /Nenhuma|Não há/);
    });
  const LOGIN = /gh auth login/;

  it('sem login, com PR ligado na configuração', () => refuses(configOf({ git: { openPr: true } }), LOGGED_OUT, [], {}, LOGIN));
  it('sem login, com --pr', () => refuses({}, LOGGED_OUT, ['--pr'], {}, LOGIN));
  it('sem login, com RALPH_OPEN_PR', () => refuses({}, LOGGED_OUT, [], { RALPH_OPEN_PR: '1' }, LOGIN));
  it('token recusado', () => refuses({}, { gh: 'echo "gh: Bad credentials (HTTP 401)" >&2; exit 1' }, ['--pr'], {}, LOGIN));
  it('Docker parado, com a preparação que usa Docker', () =>
    refuses(configOf({ setup: ['docker compose up -d --wait'] }), { docker: 'exit 1' }, [], {}, /Docker/));

  it('sem PR e sem Docker na preparação, não confere nenhum dos dois', () =>
    withPending(roadmapOf(ALFA), (repository) => {
      const { code, output } = repository.vik(['run'], fakeTools(repository, { ...LOGGED_OUT, docker: 'exit 1' }));
      assert.equal(code, 0, output);
    }));
});

describe('conferência que não responde', () => {
  const answers = (gh, limitMs) =>
    withPending(roadmapOf(ALFA), (repository) => {
      repository.git('remote', 'add', 'origin', 'https://example.com/x.git');
      const startedAt = Date.now();
      const { output } = repository.vik(['doctor'], { ...fakeTools(repository, { gh }), RALPH_OPEN_PR: '1' });
      assert.ok(Date.now() - startedAt < limitMs, 'travou');
      assert.match(under(output, 'ℹ️'), /GitHub.*`gh auth status`/);
      assert.doesNotMatch(output, /⛔/);
    });
  it('GitHub sem rede vira ℹ️', () => answers('echo "dial tcp: timeout" >&2; exit 1', 20_000));
  // With a child that keeps the output open.
  it('GitHub parado vira ℹ️ depois de 5 segundos', () => answers('sleep 40 & sleep 40', 20_000));
});

describe('sem terminal', () => {
  it('tudo sem aprovação: não há o que rodar', () =>
    withPending(pendingFiles([['alfa', '—'], ['beta', '1']], { drafts: ['alfa'] }), (repository) => {
      const { code, output } = repository.vik(['run']);
      assert.equal(code, 1);
      assert.match(output, /Não há o que rodar/);
      assert.ok(!hasStarted(repository));
      assert.match(repository.vik(['doctor']).output, /Nada para rodar/);
    }));

  it('documento de fases sozinho sem aprovação também não', () =>
    withPending({ '.harness/phases.md': draftOf('x'), ...pendingFiles(FOUR, { drafts: ['beta'], before: '- Item' }) }, (repository) => {
      const { code, output } = repository.vik(['run', '.harness/phases.md']);
      assert.equal(code, 1);
      assert.match(output, /phases\.md/);
      // What waits in the roadmap has nothing to do with it.
      assert.doesNotMatch(output, /Beta|Item/);
      assert.equal(repository.vik(['run', docOf('alfa')]).code, 0);
    }));
});
