// Where the notifications go: an HTTP address, such as a workflow of n8n.
//
// Called by loop.sh, from the root of the project:
//   webhook.mjs warning   says when nobody will be notified
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TIMEOUT_MS = 5000;

/** Holds for every project of this machine. */
export const machineFile = () =>
  path.join(process.env.XDG_CONFIG_HOME || path.join(homedir(), '.config'), 'torvik/.env');

export const URL_VARIABLE = 'RALPH_WEBHOOK_URL';
export const KEY_VARIABLE = 'RALPH_WEBHOOK_KEY';

export const readMachineText = () => (existsSync(machineFile()) ? readFileSync(machineFile(), 'utf8') : '');

/** What the file of the machine has. */
export function readSaved(name) {
  const value = readMachineText().match(new RegExp(`^[ \\t]*(?:export[ \\t]+)?${name}[ \\t]*=(.*)$`, 'm'))?.[1];
  return value?.trim().replace(/^(["'])(.*)\1$/, '$2') ?? '';
}

/** The files of the project are never read: they belong to its own application. */
const readVariable = (name) => process.env[name] || readSaved(name);

/** RALPH_NOTIFY_CMD replaces the address: empty turns the notifications off. */
const customCommand = () => process.env.RALPH_NOTIFY_CMD;
export const isDisabled = () => customCommand() === '';
export const hasDestination = () => Boolean(customCommand() || readVariable(URL_VARIABLE));

export const notificationWarning = () =>
  isDisabled() || hasDestination() ? null : 'sem notificação: configure o webhook com `vik config`.';

/** Null when it was accepted, or { message, isOffline }. Never has the address nor the key. */
export async function send(root, event) {
  const body = JSON.stringify(event);
  if (customCommand()) {
    const { status } = spawnSync(customCommand(), [event.type], { cwd: root, input: body, timeout: TIMEOUT_MS, stdio: ['pipe', 'ignore', 'ignore'] });
    return status === 0 ? null : { message: 'o comando de notificação falhou', isOffline: true };
  }
  const key = readVariable(KEY_VARIABLE);
  try {
    const response = await fetch(readVariable(URL_VARIABLE), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(key ? { 'X-Webhook-Key': key } : {}) },
      body,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    await response.body?.cancel();
    return response.ok ? null : { message: `o webhook respondeu ${response.status}`, isOffline: false };
  } catch {
    return { message: 'o webhook não respondeu', isOffline: true };
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const warning = notificationWarning();
  if (warning) console.log(warning);
}
