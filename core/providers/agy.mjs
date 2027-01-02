// Antigravity CLI (`agy`).
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';

import { READ_ONLY, splitCommands } from '../guards/allow-list.mjs';
import { AgyStream } from './agy-stream.mjs';

const HOOK = path.resolve(import.meta.dirname, '../../agy/hooks/guard.mjs');
const RATE_LIMITED = 429;
const CALL_TIMEOUT_MS = 120_000;
const LOGIN_TIMEOUT_MS = 10_000;
/** The Stop hook runs the checks of the project. */
const HOOK_SECONDS = { PreToolUse: 30, PostToolUse: 60, Stop: 600 };

const defaults = {
  implement: { model: 'gemini-4-neon', effort: 'medium' },
  review: { model: 'gemini-4-neon', effort: 'xhigh' },
};

const binary = () => process.env.RALPH_AGENT_CMD || 'agy';
const sessionsDir = () => path.join(process.env.XDG_DATA_HOME || path.join(homedir(), '.local/share'), 'torvik/sessions');

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

/** Left by a session that was killed by force. */
function removeOldSessions(folder) {
  for (const name of existsSync(folder) ? readdirSync(folder) : [])
    if (!isAlive(Number(name.split('-')[0]))) rmSync(path.join(folder, name), { recursive: true, force: true });
}

/**
 * `agy` only reads hooks from a folder of the workspace, so each session gets its
 * own, outside the project. The name is random: a project turns off a hook whose
 * name it knows.
 */
function createHooks() {
  removeOldSessions(sessionsDir());
  const id = randomBytes(8).toString('hex');
  const folder = path.join(sessionsDir(), `${process.pid}-${id}`);
  const handler = (event) => ({ type: 'command', command: `"${process.execPath}" "${HOOK}"`, timeout: HOOK_SECONDS[event] });
  const grouped = (event) => [{ matcher: '*', hooks: [handler(event)] }];
  mkdirSync(path.join(folder, '.agents'), { recursive: true, mode: 0o700 });
  writeFileSync(
    path.join(folder, '.agents/hooks.json'),
    JSON.stringify({ [`torvik-${id}`]: { PreToolUse: grouped('PreToolUse'), PostToolUse: grouped('PostToolUse'), Stop: [handler('Stop')] } }),
  );
  return folder;
}

/** "Bash(npm run lint:*)" → "npm run lint". A pattern with * in the middle only exists to forbid. */
const commandOf = (rule) => rule.match(/^Bash\(([^*]+?)(?::\*)?\)$/)?.[1];
const patternOf = (rule) => rule.match(/^Bash\((.+\*.*)\)$/)?.[1];
const domainOf = (rule) => rule.match(/^WebFetch\(domain:(.+)\)$/)?.[1];
const pick = (rules, read) => [...new Set(rules.map(read).filter(Boolean))];

function settingsFor(allow, commands) {
  return {
    permissions: {
      allow: [...[...READ_ONLY, ...new Set(commands.flatMap(splitCommands))].map((command) => `command(${command})`), ...pick(allow, domainOf).map((domain) => `read_url(${domain})`)],
      // The hook is the protection. This one is left if it does not run.
      deny: ['read_file(.env)', 'write_file(.env)', 'read_file(.env.local)', 'write_file(.env.local)', 'mcp(*)'],
    },
  };
}

const NOTES = {
  implement: 'Antes de começar, leia também o `CLAUDE.md` da raiz e os arquivos que ele importa, se existirem: são regras do projeto. Rode cada comando sozinho, sem redirecionar a saída. Para procurar um texto, use `git grep --untracked -n`.',
  review: 'Não escreva plano nem artefato: a resposta é só a revisão, e a primeira linha é `APROVADO` ou `REPROVADO`. Rode cada comando sozinho, sem redirecionar a saída. Para procurar um texto, use `git grep --untracked -n`.',
};

function promptFor({ role, prompt, rules }) {
  if (role !== 'review') return `${prompt}\n\n${NOTES.implement}`;
  return [rules.agents['torvik-reviewer'].prompt, NOTES.review, prompt].join('\n\n');
}

const choose = ({ model, effort }) => ['--model', model, ...(effort ? ['--effort', effort] : [])];

function session({ role, prompt, model, effort, allowed, rules }) {
  const folder = createHooks();
  const { allow, deny } = rules.settings.permissions;
  const commands = [...pick(allow, commandOf), ...allowed];
  const args = [
    // A shared server would run the hooks with the environment of another session.
    ...['--no-server', '--add-dir', folder],
    ...['--mode', role === 'review' ? 'plan' : 'accept-edits'],
    ...choose({ model, effort }),
    ...['--settings', JSON.stringify(settingsFor(allow, commands)), '--output-format', 'stream-json'],
  ];
  return {
    args: [...args, '-p', promptFor({ role, prompt, rules })],
    env: { TORVIK_ROLE: role, TORVIK_ALLOWED: JSON.stringify(commands), TORVIK_DENIED: JSON.stringify(pick(deny, patternOf)) },
    stream: () => new AgyStream(),
    /** A command without permission ends the session in silence: it goes on without it. */
    goOn: (conversation) => [
      ...args,
      ...['--conversation', conversation, '-p'],
      'A última ferramenta não foi executada: não há permissão para ela aqui. Siga sem ela, com os comandos permitidos, e termine o que foi pedido.',
    ],
    close: () => rmSync(folder, { recursive: true, force: true }),
  };
}

const refine = ({ instructions, request }) => ({ args: ['-i', `${instructions}\n\n---\n\nPedido do usuário: ${request}`], env: {} });

/** The windows of 5 hours and of the week, without spending quota. Empty when unknown. */
function readWindows(model) {
  const { stdout } = spawnSync(binary(), ['usage', '--json'], { encoding: 'utf8', timeout: CALL_TIMEOUT_MS, stdio: ['ignore', 'pipe', 'ignore'] });
  try {
    const { groups } = JSON.parse(stdout).command.data;
    const isGemini = model.startsWith('gemini');
    const group = groups.find(({ buckets = [] }) => buckets.some(({ id = '' }) => id.startsWith('gemini') === isGemini));
    return group.buckets.map(({ window, remaining_fraction: left, reset_time: reset }) => ({ window, left, until: reset ? Date.parse(reset) : null }));
  } catch {
    return [];
  }
}

function resultOf(text) {
  for (const line of text.trim().split('\n').reverse()) {
    try {
      const event = JSON.parse(line);
      if (event.type === 'result') return event;
    } catch {
      // Cut when the session was stopped.
    }
  }
  return null;
}

/** The stream does not tell the limits: they come from `agy usage`. */
function readSession(text, model) {
  const result = resultOf(text);
  const windows = readWindows(model);
  const ended = windows.filter(({ left }) => left <= 0);
  const fiveHour = windows.find(({ window }) => window === '5h');
  const renewals = ended.map(({ until }) => until).filter(Number.isFinite);
  return {
    isQuota: Boolean(result?.is_error) && result.api_error_status === RATE_LIMITED,
    isWeekly: ended.some(({ window }) => window === 'weekly'),
    until: renewals.length > 0 ? Math.max(...renewals) : null,
    usage: fiveHour?.until ? { utilization: 1 - fiveHour.left, until: fiveHour.until } : null,
    error: result?.is_error ? String(result.result ?? '') : null,
    hasAnswer: Boolean(result) && !result.is_error,
  };
}

/** Only calls the model when the limits say there is quota. */
function probe(model) {
  const limits = readSession('', model);
  if (limits.until) return { ...limits, isQuota: true, error: 'sem cota' };
  const { stdout, stderr, error } = spawnSync(binary(), ['--no-server', '--model', model, '--output-format', 'stream-json', '-p', 'Responda apenas: ok'], {
    cwd: tmpdir(),
    encoding: 'utf8',
    timeout: CALL_TIMEOUT_MS,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const stream = new AgyStream();
  for (const line of (stdout ?? '').split('\n')) stream.read(line);
  const result = stream.end(stderr ?? '');
  return {
    ...limits,
    isQuota: result?.api_error_status === RATE_LIMITED,
    hasAnswer: Boolean(result) && !result.is_error,
    error: result?.is_error ? result.result : error?.message || stderr?.trim() || 'sem resposta',
  };
}

function diagnose({ config }) {
  const isSigned = process.env.GEMINI_API_KEY || spawnSync(binary(), ['login', '--status'], { stdio: 'ignore', timeout: LOGIN_TIMEOUT_MS }).status === 0;
  return [
    ...(isSigned ? [] : ['Não consegui confirmar o login no Antigravity CLI. Se a execução falhar, rode `agy login`.']),
    ...(config.limits.maxCostUsd === null ? [] : ['O Antigravity CLI não informa o custo: o teto de custo (limits.maxCostUsd) não vale com ele.']),
  ];
}

/** The same hook that watches the agent, asked about the command. */
function refusals(command, { root, protect }) {
  const { stdout } = spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify({ hookEventName: 'PreToolUse', toolCall: { name: 'run_command', args: { CommandLine: command } } }),
    encoding: 'utf8',
    env: {
      ...process.env,
      RALPH_LOOP: '1',
      TORVIK_PROJECT_DIR: root,
      RALPH_PROTECT: JSON.stringify(protect),
      TORVIK_ALLOWED: JSON.stringify([command]),
      TORVIK_DENIED: '[]',
    },
  });
  const { decision, reason } = JSON.parse(stdout);
  return decision === 'deny' ? [`ao agente: ${command}. ${reason}`] : [];
}

export const agy = {
  id: 'agy',
  label: 'Antigravity CLI',
  hasCost: false,
  signature: '🤖 Generated with [Antigravity CLI](https://antigravity.google)',
  defaults,
  // Short names of Claude Code, which `agy` does not know.
  acceptsModel: (model) => !/^(sonnet|opus|haiku|fable)$/.test(model),
  binary,
  session,
  refine,
  readSession,
  probe,
  refusals,
  diagnose,
};
