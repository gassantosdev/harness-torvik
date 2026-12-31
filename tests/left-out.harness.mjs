// The features left out by choice: what the run does without them.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { until } from './menu-support.mjs';
import { approve, docOf, draftOf, finish, FOUR, logOf, patient, pendingFiles, withPending } from './pending-support.mjs';
import { roadmapOf } from './roadmap-support.mjs';
import { ROOT, ROADMAP } from './support.mjs';

const TWO = [['alfa', '—'], ['beta', '—']];

/** Records the type of each notification. */
function listen({ dir }) {
  const file = path.join(dir, '../events');
  const command = path.join(dir, '../notify.sh');
  writeFileSync(command, `#!/bin/sh\necho "$1" >>"${file}"\n`, { mode: 0o755 });
  return { env: { RALPH_NOTIFY_CMD: command }, types: () => (existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n') : []) };
}

describe('sem a funcionalidade pendente', () => {
  it('sem terminal: as outras rodam sem espera nem pergunta, e o log diz o que ficou de fora', () =>
    withPending(patient(pendingFiles(FOUR, { drafts: ['beta'], before: '- Conta no Stripe' })), async (repository) => {
      const events = listen(repository);
      const { code, output } = repository.vik(['run'], events.env);
      assert.equal(code, 0, output);
      assert.match(output, /Stripe/);
      assert.match(output, /Sem terminal[^\n]*Beta, Gama/);
      await finish(repository);
      const log = logOf(repository);
      assert.match(log, /Beta: ficou de fora[^\n]*aprovação/);
      assert.match(log, /Gama: bloqueada/);
      assert.deepEqual(events.types(), ['run.started', 'feature.completed', 'feature.completed', 'run.completed']);
      assert.match(repository.status(), /Alfa +entregue[\s\S]*Beta +aguardando aprovação[\s\S]*Delta +entregue/);
      // It was the choice of the user, not a failure.
      assert.match(repository.panel(), /✅ Roadmap concluído, sem: Beta, Gama/);
    }));

  it('aprovada antes da vez dela, roda, e a dependente também', () =>
    withPending(patient(pendingFiles(FOUR, { drafts: ['beta'] })), async (repository) => {
      assert.equal(repository.vik(['run'], { FAKE_MODE: 'slow' }).code, 0);
      approve(repository, 'beta');
      repository.write('.ralph/go', '');
      await finish(repository);
      assert.match(repository.status(), /Beta +entregue[\s\S]*Gama +entregue/);
      assert.doesNotMatch(logOf(repository), /ficou de fora/);
    }));

  it('uma falha não espera resposta se só sobrou o que ficou de fora', () =>
    withPending(patient(pendingFiles(TWO, { drafts: ['beta'] })), async (repository) => {
      const { code } = repository.vik(['run'], { FAKE_MODE: 'red', RALPH_MAX_ATTEMPTS: '1' });
      assert.equal(code, 0);
      await finish(repository);
      assert.match(repository.panel(), /❌ Alfa: a fase 1 falhou/);
    }));

  it('tentar de novo mantém a escolha', () =>
    withPending(patient(pendingFiles(TWO, { drafts: ['beta'] })), async (repository) => {
      repository.vik(['run'], { FAKE_MODE: 'red', RALPH_MAX_ATTEMPTS: '1' });
      await finish(repository);
      const script = `import { retryExecution } from '${path.join(ROOT, 'core/execution.mjs')}';
        retryExecution({ root: process.cwd(), document: '${ROADMAP}' }, [{ name: 'alfa' }], { action: 'restart', name: 'alfa' });`;
      const { status, stderr } = spawnSync(process.execPath, ['--input-type=module', '-e', script], { cwd: repository.dir, env: repository.env(), encoding: 'utf8' });
      assert.equal(status, 0, stderr);
      await finish(repository);
      assert.match(logOf(repository), /Beta: ficou de fora/);
    }));

  it('desaprovada durante a execução, pergunta como antes', () =>
    withPending(patient(roadmapOf(TWO)), async (repository) => {
      assert.equal(repository.vik(['run'], { FAKE_MODE: 'slow' }).code, 0);
      repository.write(docOf('beta'), draftOf('beta'));
      repository.write('.ralph/go', '');
      await until(() => repository.vik(['ps']).output.includes('esperando você'), 'a pergunta');
    }));
});
