// Says when nobody will be notified: without the address, webhook.sh is silent.
//
// Called by loop.sh, from the root of the project:
//   notifier.mjs   prints the warning, if there is one
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(import.meta.url);
const WEBHOOK = path.join(path.dirname(SCRIPT), '../notify/webhook.sh');

/** Null when there is an address, or when the user chose another command or none. */
export function notificationWarning(root) {
  if (process.env.RALPH_NOTIFY_CMD !== undefined) return null;
  const { status } = spawnSync(WEBHOOK, ['check'], { cwd: root });
  return status === 0 ? null : 'sem notificação: defina RALPH_WEBHOOK_URL no .env.local do projeto.';
}

if (process.argv[1] === SCRIPT) {
  const warning = notificationWarning(process.cwd());
  if (warning) console.log(warning);
}
