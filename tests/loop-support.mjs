import assert from 'node:assert/strict';

import { withRepository } from './support.mjs';

export const phases = (extra = '') => ({
  '.harness/phases.md': `## Fase 1: exemplo\n\n| 1.1 Exemplo | teste |\n\nDependências aprovadas: ${extra || 'nenhuma.'}\n`,
});

/** Runs the loop once from main and compares what it left behind. */
export function check(mode, expected, files = phases()) {
  withRepository(files, (repository) => {
    const { code, output } = repository.loop({ FAKE_MODE: mode });
    assert.deepEqual(
      { code, commits: repository.commits(), agentRuns: repository.agentRuns() },
      { code: expected.code, commits: expected.commits, agentRuns: expected.agentRuns },
      output,
    );
    assert.ok(output.includes(expected.message), output);
    expected.also?.(repository, output);
  });
}

export const DONE = { code: 0, commits: 1, agentRuns: 1, message: 'Concluído' };
export const stopped = (message, agentRuns = 1) => ({ code: 1, commits: 0, agentRuns, message });
