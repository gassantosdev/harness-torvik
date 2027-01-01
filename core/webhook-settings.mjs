// The address and the key of the webhook, asked by `tvk init` and
// `tvk config`. They live in the file of the machine, never in the project.
import { chmodSync, existsSync, mkdirSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { isLocalUrl } from './local-env.mjs';
import { KEY_VARIABLE, machineFile, readMachineText, readSaved, URL_VARIABLE } from './webhook.mjs';

const ONLY_THE_USER = 0o600;

function checkAddress(text) {
  const isValid = /^https?:\/\//i.test(text) && URL.canParse(text);
  return isValid || 'Use um endereço completo, como https://n8n.exemplo.com/webhook/torvik-events.';
}

/** The first definition is the one that is read. The other lines stay as they were. */
function withVariable(text, name, value) {
  const line = new RegExp(`^([ \\t]*(?:export[ \\t]+)?)${name}[ \\t]*=.*$`, 'm');
  // A function, because a key may have `$&`.
  if (line.test(text)) return text.replace(line, (_, start) => `${start}${name}=${value}`);
  return `${text}${text === '' || text.endsWith('\n') ? '' : '\n'}${name}=${value}\n`;
}

/** Replaced at once: an interruption leaves the old file whole. */
function save(changes) {
  const before = readMachineText();
  const after = changes.reduce((text, [name, value]) => withVariable(text, name, value), before);
  // It may be a link to a file kept somewhere else.
  const file = existsSync(machineFile()) ? realpathSync(machineFile()) : machineFile();
  if (after !== before) {
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const temporary = `${file}.${process.pid}`;
    writeFileSync(temporary, after, { mode: ONLY_THE_USER });
    renameSync(temporary, file);
  }
  if (existsSync(file)) chmodSync(file, ONLY_THE_USER);
}

export function describeWebhook() {
  const address = readSaved(URL_VARIABLE);
  if (!address) return '—';
  return `${address} (${readSaved(KEY_VARIABLE) ? 'chave já configurada' : 'sem chave'})`;
}

/** Nothing is written before the last answer. `guard` takes the writing, and may refuse it. */
export async function askWebhook({ ask, askHidden }, guard = (write) => write()) {
  console.log('\nO endereço e a chave do webhook valem para todos os projetos desta máquina.');
  for (const name of [URL_VARIABLE, KEY_VARIABLE])
    if (process.env[name]) console.log(`${name} está definida no terminal e vence o valor gravado, só nesta execução.`);

  const savedAddress = readSaved(URL_VARIABLE);
  const address = await ask('Endereço do webhook', savedAddress, checkAddress);
  if (/^http:/i.test(address) && !isLocalUrl(address))
    console.log('Aviso: com http fora desta máquina, a chave trafega sem proteção. Prefira https.');
  const hint = readSaved(KEY_VARIABLE) ? 'já configurada, Enter mantém' : 'a digitação não aparece; vazio se não houver';
  const key = await askHidden(`Chave do webhook (${hint})`);

  guard(() =>
    save([
      ...(address === savedAddress ? [] : [[URL_VARIABLE, address]]),
      ...(key === '' ? [] : [[KEY_VARIABLE, key]]),
    ]),
  );
}
