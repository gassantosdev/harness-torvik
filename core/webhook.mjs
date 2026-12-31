// Where the notifications go: an HTTP address, such as a workflow of n8n.
//
// Called by loop.sh, from the root of the project:
//   webhook.mjs warning   says when nobody will be notified
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { failed, readResponse, unconfirmed } from './webhook-response.mjs';

/** The webhook only answers after trying every channel. */
export const TIMEOUT_MS = 30_000;
/** It stops the whole process while it runs, the countdown of a question included. */
const COMMAND_TIMEOUT_MS = 5000;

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

/** What `readResponse` returns. Never has the address, the key nor what was received. */
export async function send(root, event) {
  const body = JSON.stringify(event);
  const count = event.recipients.length;
  if (customCommand()) {
    const { status } = spawnSync(customCommand(), [event.type], { cwd: root, input: body, timeout: COMMAND_TIMEOUT_MS, stdio: ['pipe', 'ignore', 'ignore'] });
    return status === 0 ? unconfirmed(count) : failed('command-failed', count);
  }
  const key = readVariable(KEY_VARIABLE);
  try {
    const response = await fetch(readVariable(URL_VARIABLE), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(key ? { 'X-Webhook-Key': key } : {}) },
      body,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    return readResponse(response.status, await response.text(), count);
  } catch {
    return failed('no-response', count);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const warning = notificationWarning();
  if (warning) console.log(warning);
}
