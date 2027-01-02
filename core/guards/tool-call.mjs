// Decides about one tool call, whatever the agent calls its tools.
import path from 'node:path';

import { checkCommand } from './commands.mjs';
import { Blocked } from './context.mjs';
import { checkFile } from './files.mjs';

/** New files may be added there, but the ones in Git stay as they are. */
const APPEND_ONLY = ['prisma/migrations', 'supabase/migrations'];

/** What torvik.config.json adds to the rules below, as read when the loop started. */
function readProtection() {
  const { paths = [], appendOnly = [], commands = [] } = JSON.parse(process.env.RALPH_PROTECT || '{}');
  const clean = (entry) => path.normalize(entry).replace(/\/+$/, '');
  return {
    paths: paths.map(clean),
    appendOnly: [...APPEND_ONLY, ...appendOnly.map(clean)],
    commands: commands.map((entry) => entry.trim().split(/\s+/)),
  };
}

/**
 * Why the call can't go on, or null. `call` is { command } or { file, isWrite }.
 * Fails closed: a broken check must not let the call through.
 */
export function reasonToBlock(readCall) {
  try {
    const call = readCall();
    const protection = readProtection();
    if (call.command === undefined) checkFile(call, protection);
    else checkCommand(call.command, protection);
    return null;
  } catch (error) {
    const reason = error instanceof Blocked ? error.message : `falha ao analisar a chamada (${error.message}).`;
    return `Bloqueado pelo harness: ${reason}`;
  }
}
