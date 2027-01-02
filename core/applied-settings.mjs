// "Harness configurado": tells who receives the notifications what `tvk init`
// applied. With an error it waits for the first `tvk doctor` without one.
import { architecturesOf } from './architectures.mjs';
import { PRESETS } from './config-questions.mjs';
import { loadConfig, toEnvironment } from './config.mjs';
import { database, transaction } from './database.mjs';
import { projectNameOf } from './names.mjs';
import { deliverPending, eventOutsideRun, keep } from './notifications.mjs';
import { listEnabled, PLATFORMS } from './recipients.mjs';
import { hasDestination, isDisabled } from './webhook.mjs';
import { explain } from './webhook-response.mjs';

const TYPE = 'harness.configured';
const UNITS = { s: 's', m: 'min', h: 'h' };
const labelOf = (options, name) => options.find(([value]) => value === name)?.[1] ?? name;
const joined = (parts) => parts.filter(Boolean).join(' · ');

/** "30m" becomes "30 min". */
const durationText = (duration) => `${duration.slice(0, -1)} ${UNITS[duration.at(-1)]}`;
const costText = (value) => `US$ ${value.toLocaleString('pt-BR', { minimumFractionDigits: Number.isInteger(value) ? 0 : 2, maximumFractionDigits: 2 })}`;

/** Only the kinds: a name of a variable or of a folder already tells too much. */
function protectionsOf({ personalData, protect }) {
  return joined([
    personalData && 'dados pessoais',
    protect.localEnv.length > 0 && 'variáveis só desta máquina',
    protect.blankEnv.length > 0 && 'variáveis escondidas do agente',
    protect.paths.length > 0 && 'pastas proibidas',
    protect.appendOnly.length > 0 && 'pastas que só recebem arquivos',
    protect.commands.length > 0 && 'comandos proibidos',
  ]);
}

const channelsOf = (recipients) =>
  [...Map.groupBy(recipients, ({ platform }) => platform)].map(([platform, items]) => `${PLATFORMS[platform].label} (${items.length})`).join(', ');

/** The value of each line. What was not configured is empty. */
export function describeSettings(config, recipients) {
  const { preset, architecture, checks, limits, onFailure, onQuota, git } = config;
  const { RALPH_MODEL: implementer, RALPH_REVIEW_MODEL: reviewer } = toEnvironment(config, {});
  return {
    type: joined([labelOf(PRESETS, preset), architecture ? labelOf(architecturesOf(preset), architecture) : 'sem arquitetura definida']),
    checks: checks.map(({ name }) => name).join(', '),
    models: `${implementer} implementa · ${reviewer} revisa`,
    limits: joined([
      `${limits.attempts} ${limits.attempts === 1 ? 'tentativa' : 'tentativas'}`,
      `${durationText(limits.timeout)} por sessão`,
      limits.maxCostUsd !== null && `💰 ${costText(limits.maxCostUsd)}`,
    ]),
    waits: `${durationText(onFailure.countdown)} na falha · até ${durationText(onQuota.maxWait)} pela cota`,
    git: joined([`parte de ${git.base}`, git.openPr && 'abre PR']),
    protections: protectionsOf(config),
    channels: channelsOf(recipients),
  };
}

const isDue = (projectId) => database().prepare('SELECT settings_due AS due FROM projects WHERE id = ?').get(projectId)?.due === 1;

/** For the end of `tvk init`. Without anybody to receive it, nothing is kept. */
function markDue(root) {
  if (listEnabled(root).length === 0) return;
  const db = database();
  const { projectId } = loadConfig(root);
  transaction(db, () => db.prepare('UPDATE projects SET settings_due = 1 WHERE id = ?').run(projectId));
}

/** Both or none: it is neither lost nor sent twice. False when another process was faster. */
function keepSettings(root, config, recipients) {
  const event = eventOutsideRun(TYPE, projectNameOf(config, root), { settings: describeSettings(config, recipients) });
  const db = database();
  return transaction(db, () => {
    const { changes } = db.prepare('UPDATE projects SET settings_due = 0 WHERE id = ? AND settings_due = 1').run(config.projectId);
    if (changes === 0) return false;
    keep(db, null, config.projectId, event);
    return true;
  });
}

async function sendDue(root, isReady) {
  const config = loadConfig(root);
  const recipients = listEnabled(root);
  if (recipients.length === 0 || !isDue(config.projectId)) return;
  if (!isReady) {
    console.log('A mensagem com a configuração sai quando o `tvk doctor` passar.');
    return;
  }
  if (!keepSettings(root, config, recipients)) return;
  const problem = await deliverPending(root, config.projectId);
  if (problem) console.log(`Há avisos esperando: ${explain(problem)} O Torvik tenta de novo no próximo aviso ou no \`tvk notify\`.`);
  else if (hasDestination()) console.log('Configuração enviada a quem recebe os avisos.');
  else console.log('A mensagem com a configuração espera o endereço do webhook. Configure com `tvk config`.');
}

/**
 * After the report of the doctor. `isReady` is its result, and `isNew` is for
 * the end of `tvk init`. Never throws: neither of them depends on this.
 */
export async function reportSettings(root, isReady, { isNew = false } = {}) {
  if (isDisabled()) return;
  try {
    if (isNew) markDue(root);
    await sendDue(root, isReady);
  } catch (error) {
    // Not ready, the report already told what is wrong.
    if (isReady) console.log(`O envio da configuração falhou: ${error.message}`);
  }
}
