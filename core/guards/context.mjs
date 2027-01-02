// What every guard needs to know about the session that is being watched.
import { homedir } from 'node:os';
import path from 'node:path';

export const IS_LOOP = process.env.RALPH_LOOP === '1';
export const PROJECT_DIR = process.env.TORVIK_PROJECT_DIR ?? process.env.CLAUDE_PROJECT_DIR ?? process.cwd();
const HARNESS_DIR = path.resolve(import.meta.dirname, '../..');
// The installation and the database: no phase needs them, so the agent may not
// even mention them in a command.
export const OUTSIDE_PATHS = [
  ...(HARNESS_DIR === path.resolve(PROJECT_DIR) ? [] : [HARNESS_DIR]),
  path.join(process.env.XDG_DATA_HOME || path.join(homedir(), '.local/share'), 'torvik'),
  path.join(process.env.XDG_CONFIG_HOME || path.join(homedir(), '.config'), 'torvik'),
];

/** The reason to refuse a call, in the words the agent will read. */
export class Blocked extends Error {}

export function block(reason) {
  throw new Blocked(reason);
}

export const isInside = (relativePath, entry) =>
  entry === '.' || relativePath === entry || relativePath.startsWith(`${entry}/`);
