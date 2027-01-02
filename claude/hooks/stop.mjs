// Stop: runs the checks of every phase when something changed. Holds the agent
// only once: after that the loop runs them again and rejects the phase.
import { readFileSync } from 'node:fs';

import { findPendingWork } from '../../core/guards/end-checks.mjs';

const { stop_hook_active: wasHeld } = JSON.parse(readFileSync(0, 'utf8'));
const work = wasHeld ? null : findPendingWork();
if (work) {
  process.stderr.write(work);
  process.exitCode = 2;
}
