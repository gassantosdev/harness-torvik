// What the agents read as configuration and instructions, of every provider. The
// loop protects all of them: a project may use one agent today and another tomorrow.
//
// Usage (called by loop.sh only):
//   node core/agent-files.mjs dirs|docs   one per line
import { fileURLToPath } from 'node:url';

/** Antigravity accepts the four names of its folder. */
export const AGENT_DIRS = ['.claude', '.agents', '.agent', '_agents', '_agent'];
export const AGENT_DOCS = ['CLAUDE.md', 'AGENTS.md', 'GEMINI.md'];

if (process.argv[1] === fileURLToPath(import.meta.url))
  console.log({ dirs: AGENT_DIRS, docs: AGENT_DOCS }[process.argv[2]].join('\n'));
