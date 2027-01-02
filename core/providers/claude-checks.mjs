// What only Claude Code can get wrong in a project, for `tvk doctor`.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

const HOOK = path.resolve(import.meta.dirname, '../../claude/hooks/pre-tool-use.mjs');

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/** "Bash(npm run lint:*)" → does it cover this command? */
function covers(rule, command) {
  const pattern = rule.match(/^Bash(?:\((.*)\))?$/);
  if (!pattern) return false;
  const text = pattern[1] ?? '*';
  const prefix = text.replace(/:\*$/, '*');
  const expression = prefix.split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*');
  return new RegExp(`^${expression}$`).test(command) || (text.endsWith(':*') && command === text.slice(0, -2));
}

const projectSettings = (root) =>
  ['settings.json', 'settings.local.json'].map((name) => [
    `.claude/${name}`,
    readJson(path.join(root, '.claude', name))?.permissions ?? {},
  ]);

/** The same hook that watches the agent, asked about the command. */
function hookReason(command, { root, protect }) {
  const { status, stderr } = spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify({ tool_name: 'Bash', tool_input: { command } }),
    encoding: 'utf8',
    env: { ...process.env, RALPH_LOOP: '1', CLAUDE_PROJECT_DIR: root, RALPH_PROTECT: JSON.stringify(protect) },
  });
  return status === 0 ? null : stderr.trim();
}

export function refusals(command, context) {
  const reason = hookReason(command, context);
  const denied = projectSettings(context.root).find(([, { deny = [] }]) => deny.some((rule) => covers(rule, command)));
  return [...(reason ? [`ao agente: ${command}. ${reason}`] : []), ...(denied ? [`em ${denied[0]}: ${command}.`] : [])];
}

function isTrusted(root) {
  const projects = readJson(path.join(process.env.CLAUDE_CONFIG_DIR || homedir(), '.claude.json'))?.projects ?? {};
  for (let folder = root; ; folder = path.dirname(folder)) {
    if (projects[folder]?.hasTrustDialogAccepted) return true;
    if (folder === path.dirname(folder)) return false;
  }
}

export function diagnose({ root }) {
  if (isTrusted(root)) return [];
  const hasProjectAllow = projectSettings(root).some(([, { allow = [] }]) => allow.length > 0);
  const effect = hasProjectAllow ? ' As permissões do .claude do projeto não vão valer.' : '';
  return [`A pasta não é confiável no Claude Code.${effect} Abra \`claude\` nela uma vez e aceite.`];
}
