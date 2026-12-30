// Who receives the notifications of a project. An address is personal data: it
// lives in the database and is never printed whole.
import { loadConfig } from './config.mjs';
import { database, transaction } from './database.mjs';
import { saveProject } from './runs.mjs';

const phone = {
  hint: 'Número com DDI e DDD, como 5511999998888',
  clean: (text) => text.replace(/[\s()+-]/g, ''),
  pattern: /^[1-9]\d{10,14}$/,
};

/** Tokens and keys stay in n8n: here only the destination. */
export const PLATFORMS = {
  discord: { label: 'Discord', hint: 'ID do canal, só números', pattern: /^\d{17,20}$/ },
  telegram: { label: 'Telegram', hint: 'ID do chat, depois de iniciar a conversa com o bot', pattern: /^-?\d{5,15}$/ },
  'whatsapp-evolution': { label: 'WhatsApp (Evolution)', ...phone },
  'whatsapp-meta': { label: 'WhatsApp (Meta)', ...phone },
};

export function cleanAddress(platform, text) {
  const { clean = (value) => value, pattern } = PLATFORMS[platform];
  const address = clean(text.trim());
  return pattern.test(address) ? address : null;
}

export const maskAddress = (address) => `…${address.slice(-4)}`;

const projectIdOf = (root) => loadConfig(root).projectId;

export const listRecipients = (root) =>
  database().prepare('SELECT id, platform, address, scope FROM recipients WHERE project_id = ? ORDER BY id').all(projectIdOf(root));

export function addRecipient(root, { platform, address, scope }) {
  const db = database();
  const projectId = projectIdOf(root);
  return transaction(db, () => {
    saveProject(db, projectId, root);
    return db
      .prepare(
        `INSERT INTO recipients (project_id, platform, address, scope) VALUES (?, ?, ?, ?)
         ON CONFLICT (project_id, platform, address) DO UPDATE SET scope = excluded.scope RETURNING id`,
      )
      .get(projectId, platform, address, scope).id;
  });
}

export function removeRecipient(id) {
  const db = database();
  transaction(db, () => db.prepare('DELETE FROM recipients WHERE id = ?').run(id));
}
