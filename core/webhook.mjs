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

function readVariable(name, root) {
  if (process.env[name]) return process.env[name];
  for (const file of [path.join(root, '.env.local'), path.join(root, '.env'), machineFile()]) {
    if (!existsSync(file)) continue;
    const value = readFileSync(file, 'utf8').match(new RegExp(`^\\s*(?:export\\s+)?${name}\\s*=(.*)$`, 'm'))?.[1];
    const text = value?.trim().replace(/^(["'])(.*)\1$/, '$2');
    if (text) return text;
  }
  return '';
}

/** RALPH_NOTIFY_CMD replaces the address: empty turns the notifications off. */
const customCommand = () => process.env.RALPH_NOTIFY_CMD;
export const isDisabled = () => customCommand() === '';
export const hasDestination = (root) => Boolean(customCommand() || readVariable('RALPH_WEBHOOK_URL', root));

export const notificationWarning = (root) =>
  isDisabled() || hasDestination(root) ? null : `sem notificação: defina RALPH_WEBHOOK_URL em ${machineFile()}.`;

/** Null when it was accepted, or { message, isOffline }. Never has the address nor the key. */
export async function send(root, event) {
  const body = JSON.stringify(event);
  if (customCommand()) {
    const { status } = spawnSync(customCommand(), [event.type], { cwd: root, input: body, timeout: TIMEOUT_MS, stdio: ['pipe', 'ignore', 'ignore'] });
    return status === 0 ? null : { message: 'o comando de notificação falhou', isOffline: true };
  }
  const key = readVariable('RALPH_WEBHOOK_KEY', root);
  try {
    const response = await fetch(readVariable('RALPH_WEBHOOK_URL', root), {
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
  const warning = notificationWarning(process.cwd());
  if (warning) console.log(warning);
}
