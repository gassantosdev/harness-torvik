// Claude Code (`claude`).
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

const RATE_LIMITED = 429;
const PROBE_TIMEOUT_MS = 120_000;
const REVIEWER = 'torvik-reviewer';

const binary = () => process.env.RALPH_AGENT_CMD || 'claude';

/** `allowed` are commands that only this phase may run, with any argument. */
function session({ role, prompt, model, budget, allowed, rules }) {
  return {
    args: [
      ...['-p', prompt, '--output-format', 'stream-json', '--verbose'],
      ...['--permission-mode', 'dontAsk', '--setting-sources', 'project,local', '--strict-mcp-config'],
      ...['--settings', JSON.stringify(rules.settings), '--agents', JSON.stringify(rules.agents)],
      // Claude Code also stops the session itself when it reaches the limit.
      ...(budget ? ['--max-budget-usd', budget] : []),
      ...(role === 'review' ? ['--agent', REVIEWER] : []),
      ...['--model', model],
      ...(allowed.length > 0 ? ['--allowedTools', ...allowed.map((command) => `Bash(${command}:*)`)] : []),
    ],
    env: { ENABLE_CLAUDEAI_MCP_SERVERS: 'false', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' },
  };
}

const refine = ({ instructions, request }) => ({ args: ['--append-system-prompt', instructions, request], env: {} });

/** The last limits and the result of a session. */
export function readSession(text) {
  let limits = null;
  let result = null;
  for (const line of text.split('\n')) {
    if (!line.includes('"rate_limit_event"') && !line.includes('"result"')) continue;
    let event = null;
    try {
      event = JSON.parse(line);
    } catch {
      // Cut when the session was stopped.
    }
    if (event?.type === 'rate_limit_event') limits = event.rate_limit_info ?? limits;
    if (event?.type === 'result') result = event;
  }
  const isRejected = limits?.status === 'rejected';
  const windows = Object.entries(limits?.unifiedWindows ?? {}).filter(([, { status }]) => status === 'rejected');
  if (windows.length === 0 && isRejected) windows.push([limits.rateLimitType ?? '', limits]);
  const renewals = windows.map(([, { resetsAt }]) => resetsAt).filter(Number.isFinite);
  const fiveHour = limits?.unifiedWindows?.five_hour ?? (limits?.rateLimitType === 'five_hour' ? limits : null);
  return {
    isQuota: Boolean(result?.is_error) && (result.api_error_status === RATE_LIMITED || isRejected),
    isWeekly: windows.some(([name]) => name.startsWith('seven_day')),
    // All of them have to be back.
    until: renewals.length > 0 ? Math.max(...renewals) * 1000 : null,
    usage: fiveHour ? { utilization: fiveHour.utilization ?? null, until: fiveHour.resetsAt * 1000 } : null,
    error: result?.is_error ? String(result.result ?? '') : null,
    hasAnswer: Boolean(result) && !result.is_error,
  };
}

/** On the model of the step: each one may have its own limit. */
function probe(model) {
  const { stdout, stderr, error } = spawnSync(
    binary(),
    [
      ...['-p', 'Responda apenas: ok', '--model', model, '--output-format', 'stream-json', '--verbose'],
      ...['--safe-mode', '--tools', '', '--strict-mcp-config', '--no-session-persistence'],
      ...['--system-prompt', 'Responda apenas: ok'],
    ],
    { encoding: 'utf8', timeout: PROBE_TIMEOUT_MS, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  const answer = readSession(stdout ?? '');
  return { ...answer, error: answer.error ?? (error?.message || stderr?.trim() || 'sem resposta') };
}

function isTrusted(root) {
  const file = path.join(process.env.CLAUDE_CONFIG_DIR || homedir(), '.claude.json');
  let projects = {};
  try {
    projects = (existsSync(file) && JSON.parse(readFileSync(file, 'utf8')).projects) || {};
  } catch {
    // Unreadable is the same as not trusted.
  }
  for (let folder = root; ; folder = path.dirname(folder)) {
    if (projects[folder]?.hasTrustDialogAccepted) return true;
    if (folder === path.dirname(folder)) return false;
  }
}

/** Texts for the doctor, none of which stops a run. */
function diagnose({ root, hasProjectAllow }) {
  if (isTrusted(root)) return [];
  const effect = hasProjectAllow ? ' As permissões do .claude do projeto não vão valer.' : '';
  return [`A pasta não é confiável no Claude Code.${effect} Abra \`claude\` nela uma vez e aceite.`];
}

export const claude = { id: 'claude', label: 'Claude Code', binary, session, refine, readSession, probe, diagnose };
