// What each notification says. One template for all of them: the lines always
// come in the same order, and the ones without data are left out. The workflow
// only adds the marks of each channel, without knowing the types.
import { money } from './costs.mjs';
import { attemptLimit } from './progress.mjs';

export const MAX_TEXT = 400;
const MAX_REASON = 200;
const SECRET =
  /(sk-[\w-]{16,}|gh[pousr]_\w{20,}|AKIA[0-9A-Z]{16}|eyJ[\w-]{10,}\.[\w.-]+|\b\w+:\/\/[^\s:@/]+:[^\s@]+@\S+|\b\w*(?:key|token|secret|password|senha)\w*\s*[=:]\s*\S+)/gi;

export const clean = (text, limit = MAX_TEXT) => {
  const short = String(text ?? '').replace(SECRET, '[oculto]').replace(/[ \t]+/g, ' ').trim();
  return short.length > limit ? `${short.slice(0, limit - 1)}…` : short;
};
/** The channel would notify whoever has that name. The invisible character keeps the text as it was written. */
export const withoutMentions = (text) => text.replaceAll('@', '@\u2060');
const cleanReason = (text) => clean(clean(text, Infinity).replace(/\s+/g, ' '), MAX_REASON);

export const timeOf = (ms) => new Date(ms).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
export const dateOf = (ms) =>
  `${new Date(ms).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })} às ${timeOf(ms)}`;
const whenOf = (ms) => (new Date(ms).toDateString() === new Date().toDateString() ? timeOf(ms) : dateOf(ms));
export const lateNotice = (createdAt) => `Aviso atrasado, de ${dateOf(createdAt)}`;

const moneyText = (value) => money(value).replace('.', ',');
const minutes = (ms) => {
  const total = Math.round(ms / 60_000);
  if (total < 1) return 'menos de 1 min';
  return total < 60 ? `${total} min` : `${Math.floor(total / 60)} h ${total % 60} min`;
};
const spent = ({ costUsd, durationMs }) => `${moneyText(costUsd)} · ${minutes(durationMs)}`;

/** From what history.mjs recorded: the commands that failed, or the first problem of the review. */
export function shortReason(text) {
  const reasons = text.split(/ \| (?=checagem: |revisor: )/);
  const [first] = reasons;
  if (first.startsWith('revisor: ')) return first.replace('revisor: ', 'revisão reprovada: ');
  return reasons.map((reason) => reason.replace(/^checagem: /, '')).join(', ');
}

const placed = ({ number, total }, name) => [number && `${number}/${total}`, name].filter(Boolean).join(' · ');
const counted = ({ done, total }) => `${done} de ${total}`;

/** In order: applied-settings.mjs writes the values. */
const SETTINGS = [
  ['type', '🧱', 'Projeto'],
  ['checks', '✔️', 'Checagens'],
  ['models', '🤖', 'Modelos'],
  ['limits', '🔁', 'Limites'],
  ['waits', '⏳', 'Esperas'],
  ['git', '🌿', 'Git'],
  ['protections', '🛡️', 'Proteções'],
  ['channels', '🔔', 'Avisos'],
];

/** Every line there is, in order: symbol, name, value and, in a few, the items below it. */
const LINES = [
  ['runs', '📋', 'Funcionalidades', ({ starting }) => starting?.runs.count, ({ starting }) => starting.runs.items],
  ['out', '⏸️', 'Ficam de fora', ({ starting }) => starting?.out.count || '', ({ starting }) => starting.out.items],
  ['document', '📋', 'Funcionalidade', ({ feature }) => feature && withoutMentions(feature.name)],
  ['feature', '📋', 'Funcionalidade', ({ feature }) => feature && placed(feature, feature.name)],
  ['phase', '🧩', 'Fase', ({ phase }) => phase && placed(phase, phase.title)],
  ['phases', '🧩', 'Fases', ({ phases }) => phases && counted(phases)],
  ['attempt', '🔁', 'Tentativa', ({ attempt }) => attempt && `${attempt.number} de ${attemptLimit(attempt.number, attempt.max)}`],
  ['reason', '⚠️', 'Motivo', ({ reason }) => cleanReason(reason)],
  ['delivered', '📊', 'Entregues', ({ delivered }) => delivered && counted(delivered)],
  ['inPhase', '⏱️', 'Nesta fase', timeAndCost],
  ['inFeature', '⏱️', 'Na funcionalidade', timeAndCost],
  ['inRun', '⏱️', 'Na execução', timeAndCost],
  ['link', '🔗', 'PR', ({ link }) => link],
  ...SETTINGS.map(([key, symbol, label]) => [key, symbol, label, ({ settings }) => settings?.[key]]),
];

function timeAndCost({ durationMs, costUsd }) {
  return [durationMs > 0 && minutes(durationMs), costUsd > 0 && `💰 ${moneyText(costUsd)}`].filter(Boolean).join(' · ');
}

const NEXT = 'Sem resposta, segue para a próxima.';
const TEST = 'Os avisos do Torvik vão chegar aqui.';

const WAITING_ANSWER = {
  symbol: '❓',
  status: ({ until }) => `Aguardando você até ${whenOf(until)}`,
  lines: ['feature', 'phase', 'attempt', 'reason'],
  action: () => `Responda em \`vik watch\`. ${NEXT}`,
  title: ({ feature }) => `${feature.name} falhou: o que fazer?`,
  details: ({ message, until }) =>
    [message, `Responda em \`vik watch\`. Sem resposta, segue adiante às ${timeOf(until)}.`].filter(Boolean).join('\n'),
};
const WAITING_APPROVAL = {
  ...WAITING_ANSWER,
  status: ({ until }) => `Aguardando a sua aprovação até ${whenOf(until)}`,
  lines: ['feature'],
  action: () => `Aprove o documento de fases ou responda em \`vik watch\`. ${NEXT}`,
  title: ({ feature }) => `${feature.name} espera a sua aprovação`,
};

/** Title and details are what the workflow without the lines reads. Without its own, the details repeat the lines. */
const TEMPLATES = {
  'run.started': {
    symbol: '🚀',
    status: () => 'Execução iniciada',
    lines: ['runs', 'out', 'document'],
    action: () => 'Acompanhe com `vik watch`.',
    title: () => 'Execução iniciada',
  },
  'phase.completed': {
    symbol: '✅',
    status: () => 'Fase concluída',
    lines: ['feature', 'phase', 'attempt', 'inPhase'],
    title: ({ feature, phase }) => `${feature.name}: fase ${phase.number} de ${phase.total} entregue`,
    details: (facts) => `${facts.phase.title}\n${spent(facts)}`,
  },
  'feature.completed': {
    symbol: '📦',
    status: () => 'Funcionalidade concluída',
    lines: ['feature', 'phases', 'inFeature', 'link'],
    title: ({ feature }) => `${feature.name} entregue${feature.number ? ` (${feature.number} de ${feature.total})` : ''}`,
    details: spent,
  },
  'quota.waiting': {
    symbol: '⏳',
    status: ({ until }) => `Aguardando cota até ${whenOf(until)}`,
    lines: ['feature', 'phase'],
    action: () => 'Continua sozinho depois disso.',
    title: ({ until }) => `Sem cota até ${whenOf(until)}`,
    details: ({ feature }) => `${feature ? `${feature.name} continua` : 'A execução continua'} sozinha depois disso.`,
  },
  'answer.waiting': WAITING_ANSWER,
  'run.completed': {
    symbol: '🏁',
    status: () => 'Execução concluída',
    lines: ['feature', 'delivered', 'inRun', 'link'],
    title: ({ feature, message }) => (feature ? `${feature.name} entregue` : message),
    details: spent,
  },
  'run.failed': {
    symbol: '❌',
    status: () => 'Execução parada',
    lines: ['feature', 'phase', 'reason', 'delivered', 'inRun'],
    // Without a document, `vik run` runs the roadmap.
    action: ({ document }) => `Corrija e rode \`vik run${document ? ` ${document}` : ''}\`: continua de onde parou.`,
    title: () => 'A execução parou',
    details: (facts) => `${facts.message}\n${spent(facts)}`,
  },
  'harness.configured': {
    symbol: '⚙️',
    status: () => 'Harness configurado',
    lines: SETTINGS.map(([key]) => key),
    action: () => 'Para alterar, use `vik config`.',
    title: () => 'Harness configurado',
  },
  test: {
    symbol: '🔔',
    status: () => 'Teste',
    lines: [],
    text: TEST,
    title: () => 'Mensagem de teste',
    details: () => TEST,
  },
};

/** `lines` is [{ symbol, label, value, items? }]; a line of plain text has neither symbol nor label. */
export function compose(type, given) {
  const facts = { costUsd: 0, durationMs: 0, ...given };
  const template = facts.kind === 'approval' ? WAITING_APPROVAL : TEMPLATES[type];
  const lines = LINES.filter(([key]) => template.lines.includes(key))
    .map(([, symbol, label, read, readItems]) => ({ symbol, label, value: clean(read(facts)), readItems }))
    .filter(({ value }) => value !== '')
    .map(({ readItems, ...line }) => {
      const items = readItems?.(facts) ?? [];
      return items.length > 0 ? { ...line, items } : line;
    });
  const details = template.details?.(facts) ?? lines.flatMap(({ label, value, items = [] }) => [`${label}: ${value}`, ...items]).join('\n');
  return {
    title: clean(template.title(facts)),
    details: clean(details),
    status: { symbol: template.symbol, text: template.status(facts) },
    lines: template.text ? [...lines, { symbol: null, label: null, value: template.text }] : lines,
    action: template.action?.(facts) ?? null,
  };
}
