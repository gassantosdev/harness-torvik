import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after } from 'node:test';

import { until } from './menu-support.mjs';
import { ROOT } from './support.mjs';

const servers = [];

/** A webhook of its own, so that the tests do not mix their events. */
export async function openWebhook() {
  const folder = mkdtempSync(path.join(tmpdir(), 'harness-test-webhook-'));
  servers.push({ folder, child: spawn(process.execPath, [path.join(ROOT, 'tests/fake-webhook.mjs'), folder], { stdio: 'ignore' }) });
  await until(() => existsSync(path.join(folder, 'port')), 'o webhook abrir');
  const file = path.join(folder, 'received');
  const read = () => (existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : []);
  const url = `http://127.0.0.1:${readFileSync(path.join(folder, 'port'), 'utf8')}/`;
  return {
    url,
    env: { RALPH_NOTIFY_CMD: undefined, RALPH_WEBHOOK_URL: url, RALPH_WEBHOOK_KEY: 'chave-falsa' },
    /** See fake-webhook.mjs. With `refused`, it answers with the result of each recipient. */
    answerWith: (status, reply = {}) => writeFileSync(path.join(folder, 'reply'), JSON.stringify({ status, ...reply })),
    received: read,
    types: () => read().map(({ body }) => body.type),
  };
}
after(() => {
  for (const { folder, child } of servers) {
    child.kill();
    rmSync(folder, { recursive: true, force: true });
  }
});
