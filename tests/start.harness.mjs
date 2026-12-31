// Starting with something pending, in a terminal: the choices of the user.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { describe, it } from 'node:test';

import { approve, finish, FOUR, hasStarted, logOf, patient, pendingFiles, withPending } from './pending-support.mjs';

const hasScript = spawnSync('script', ['--version']).status === 0;
const CHOICE = '3) Cancelar';
const CONFIRM = 'Já conferiu?';
const STARTED = 'segundo plano';

describe('em um terminal', { skip: !hasScript && 'sem o comando script' }, () => {
  const withBeta = (check) => withPending(patient(pendingFiles(FOUR, { drafts: ['beta'] })), check);

  it('conferir de novo aceita o documento recém-aprovado', () =>
    withBeta(async (repository, open) => {
      const screen = open(['run']);
      assert.match(await screen.see(CHOICE), /Beta[\s\S]*Conferir de novo[\s\S]*Rodar sem Beta, Gama/);
      screen.type('1\r');
      await screen.see(CHOICE);
      approve(repository, 'beta');
      screen.type('1\r');
      await screen.see(STARTED);
      await finish(repository);
      assert.match(repository.status(), /Beta +entregue[\s\S]*Gama +entregue/);
    }));

  it('rodar sem pula a funcionalidade e as dependentes', () =>
    withBeta(async (repository, open) => {
      const screen = open(['run']);
      await screen.see(CHOICE);
      screen.type('2\r');
      await screen.see(STARTED);
      await finish(repository);
      assert.match(logOf(repository), /Beta: ficou de fora[\s\S]*Gama: bloqueada/);
      assert.match(repository.status(), /Alfa +entregue[\s\S]*Delta +entregue/);
    }));

  it('cancelar, ou Ctrl+C, não cria a execução', () =>
    withBeta(async (repository, open) => {
      for (const key of ['3\r', '\x03']) {
        const screen = open(['run']);
        await screen.see(CHOICE);
        screen.type(key);
        await screen.end();
        assert.equal(screen.code, 1);
        assert.match(screen.output, /Cancelado/);
      }
      assert.ok(!hasStarted(repository));
    }));

  it('sem mais nada para rodar, não oferece rodar sem', () =>
    withPending(pendingFiles([['alfa', '—']], { drafts: ['alfa'] }), async (repository, open) => {
      const screen = open(['run']);
      assert.doesNotMatch(await screen.see('2) Cancelar'), /Rodar sem/);
      screen.type('2\r');
      await screen.end();
      assert.ok(!hasStarted(repository));
    }));

  it('ℹ️ pede uma confirmação só, e de novo com um item novo', () =>
    withPending(pendingFiles([['alfa', '—']], { before: '- Conta no Stripe\n- Domínio' }), async (repository, open) => {
      const refused = open(['run']);
      const list = await refused.see(CONFIRM);
      assert.match(list, /Stripe[\s\S]*Domínio/);
      refused.type('n\r');
      await refused.end();
      assert.ok(!hasStarted(repository));

      const accepted = open(['run']);
      await accepted.see(CONFIRM);
      accepted.type('s\r');
      await accepted.see(STARTED);
      await finish(repository);
      assert.doesNotMatch(repository.read('.ralph/confirmed.json'), /Stripe/);

      const again = open(['run']);
      assert.doesNotMatch(await again.see(STARTED), /Já conferiu|Stripe/);
      await finish(repository);

      repository.write('.env.example', 'NOVA=\n');
      const changed = open(['run']);
      assert.match(await changed.see(CONFIRM), /NOVA/);
    }));

  it('o menu mostra a mesma lista e faz as mesmas perguntas', () =>
    withPending(patient(pendingFiles(FOUR, { drafts: ['beta'], before: '- Conta no Stripe' })), async (repository, open) => {
      const screen = open([]);
      await screen.see('Caminho do roadmap');
      screen.type('\r');
      await screen.see('Usar a configuração');
      screen.type('\r');
      await screen.see('Iniciar?');
      screen.type('s\r');
      assert.match(await screen.see(CHOICE), /⚠️[\s\S]*Beta[\s\S]*ℹ️[\s\S]*Stripe/);
      screen.type('2\r');
      await screen.see(CONFIRM);
      screen.type('s\r');
      await screen.see(STARTED);
      await finish(repository);
      assert.match(logOf(repository), /Beta: ficou de fora/);
    }));
});
