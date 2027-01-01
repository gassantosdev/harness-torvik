// Who receives the notifications of a project. An address is personal data: it
// lives in the database and is never printed whole.
import { loadConfig } from './config.mjs';
import { database, transaction } from './database.mjs';
import { saveProject } from './runs.mjs';

/** Tokens, keys and the service that delivers stay in n8n: here only the destination. */
export const PLATFORMS = {
  discord: { label: 'Discord', hint: 'ID do canal, só números', pattern: /^\d{17,20}$/ },
  telegram: {
    label: 'Telegram',
    hint: 'ID do chat, depois de iniciar a conversa com o bot, ou ID do grupo',
    pattern: /^-?\d{5,15}$/,
    isList: true,
  },
  whatsapp: {
    label: 'WhatsApp',
    hint: 'Número com DDI e DDD, como 5511999998888',
    clean: (text) => text.replace(/[\s()+-]/g, ''),
    pattern: /^[1-9]\d{10,14}$/,
    isList: true,
  },
};

export function cleanAddress(platform, text) {
  const { clean = (value) => value, pattern } = PLATFORMS[platform];
  const address = clean(text.trim());
  return pattern.test(address) ? address : null;
}

/** Returns { addresses }, or { problem } without repeating what was typed. */
export function readAddresses(platform, text) {
  const { hint, isList } = PLATFORMS[platform];
  const items = text.split(',').filter((item) => item.trim() !== '');
  if (items.length === 0) return { problem: `Informe ${isList ? 'pelo menos um' : 'o destinatário'}. ${hint}.` };
  if (!isList && items.length > 1) return { problem: 'Aqui, cada cadastro recebe um canal. Para avisar em outro, adicione de novo.' };
  const addresses = items.map((item) => cleanAddress(platform, item));
  const wrong = addresses.flatMap((address, index) => (address === null ? [index + 1] : []));
  if (wrong.length === 0) return { addresses: [...new Set(addresses)] };
  const where = wrong.length === 1 ? `na posição ${wrong[0]}` : `nas posições ${wrong.join(', ')}`;
  return { problem: `Valor inválido${items.length > 1 ? ` ${where}` : ''}. Nada foi gravado. ${hint}.` };
}

export const maskAddress = (address) => `…${address.slice(-4)}`;

const projectIdOf = (root) => loadConfig(root).projectId;

export const listRecipients = (root) =>
  database()
    .prepare('SELECT id, platform, address, scope, is_enabled FROM recipients WHERE project_id = ? ORDER BY id')
    .all(projectIdOf(root))
    .map(({ is_enabled: isEnabled, ...recipient }) => ({ ...recipient, isEnabled: isEnabled === 1 }));

/** Without the ones that the user switched off. */
export const listEnabled = (root) => listRecipients(root).filter(({ isEnabled }) => isEnabled);

/** What is still waiting for the others is old news here: marked as settled, it does not arrive. */
function enable(db, id) {
  const { changes } = db.prepare('UPDATE recipients SET is_enabled = 1 WHERE id = ? AND is_enabled = 0').run(id);
  if (changes === 0) return;
  db.prepare(
    `INSERT INTO deliveries (event_id, recipient_id, delivered_at)
     SELECT events.id, recipients.id, ? FROM events JOIN recipients ON recipients.project_id = events.project_id
     WHERE recipients.id = ? AND events.delivered_at IS NULL
     ON CONFLICT (event_id, recipient_id) DO UPDATE SET delivered_at = excluded.delivered_at, error = NULL`,
  ).run(Date.now(), id);
}

export function switchOn(ids) {
  const db = database();
  transaction(db, () => ids.forEach((id) => enable(db, id)));
}

export function switchOff(ids) {
  const db = database();
  const disable = db.prepare('UPDATE recipients SET is_enabled = 0 WHERE id = ?');
  transaction(db, () => ids.forEach((id) => disable.run(id)));
}

/** All or none. They may take the place of another one, and one that was off is on again. Returns the IDs. */
export function addRecipients(root, recipients, replacedId = null) {
  const db = database();
  const config = loadConfig(root);
  const { projectId } = config;
  return transaction(db, () => {
    saveProject(db, config, root);
    const add = db.prepare(
      `INSERT INTO recipients (project_id, platform, address, scope) VALUES (?, ?, ?, ?)
       ON CONFLICT (project_id, platform, address) DO UPDATE SET scope = excluded.scope RETURNING id`,
    );
    const ids = recipients.map(({ platform, address, scope }) => add.get(projectId, platform, address, scope).id);
    for (const id of ids) enable(db, id);
    // The same address keeps its deliveries.
    if (replacedId !== null && !ids.includes(replacedId)) db.prepare('DELETE FROM recipients WHERE id = ?').run(replacedId);
    return ids;
  });
}

export function removeRecipient(id) {
  const db = database();
  transaction(db, () => db.prepare('DELETE FROM recipients WHERE id = ?').run(id));
}
