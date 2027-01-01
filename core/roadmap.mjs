// Runs the features of a roadmap in order.
//
// Usage:
//   node core/roadmap.mjs run [roadmap.md] [--pr]
//   node core/roadmap.mjs status [roadmap.md] [--all]
import path from 'node:path';

import { applyConfig } from './config.mjs';
import { loadRoadmap, statusTable } from './roadmap-index.mjs';
import { runRegistered } from './roadmap-run.mjs';

async function main([command, ...args]) {
  applyConfig();
  const roadmap = args.find((arg) => !arg.startsWith('-')) ?? process.env.RALPH_ROADMAP;
  const relative = path.relative(process.cwd(), path.resolve(roadmap));
  if (command === 'status') {
    const rows = loadRoadmap(relative);
    const shown = args.includes('--all') ? rows.map(({ name }) => name) : null;
    console.log(statusTable(relative, rows, process.env.RALPH_BASE_BRANCH, { shown }));
    return 0;
  }
  if (command === 'run') return runRegistered(relative, args.filter((arg) => arg === '--pr'));
  console.log('Uso: roadmap.mjs <run|status> [roadmap.md] [--pr | --all]');
  return 1;
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  console.error(`[roadmap] PAROU: ${error.message}`);
  process.exitCode = 1;
}
