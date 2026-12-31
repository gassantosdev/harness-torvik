// What the webhook answers: one result for each recipient. The format is in
// docs/decisoes.md (D20). Nothing it writes is repeated to the user.

/** `isFromChannel`: the webhook may answer it. The others are found out here. */
const CAUSES = {
  'key-refused': { reason: 'o n8n recusou a chave', advice: 'Troque a chave com `tvk config`.' },
  'workflow-not-found': {
    reason: 'o n8n não encontrou o workflow',
    advice: 'Publique o workflow no n8n e confira o endereço com `tvk config`.',
  },
  'channel-disconnected': { reason: 'o canal está desconectado', advice: 'Conecte o canal de novo no serviço que o n8n usa.', isFromChannel: true },
  'channel-credential-refused': {
    reason: 'o canal recusou a credencial do n8n',
    advice: 'Corrija a credencial do canal no n8n.',
    isFromChannel: true,
  },
  'invalid-recipient': { reason: 'o canal não aceitou o destinatário', advice: 'Confira o destinatário.', isFromChannel: true },
  'no-response': {
    reason: 'sem resposta do webhook ou do canal',
    advice: 'Confira se o n8n e o canal estão no ar, e o endereço com `tvk config`.',
    isFromChannel: true,
  },
  'unknown-error': { reason: 'erro desconhecido', advice: 'Veja a execução do workflow no n8n.', isFromChannel: true },
  'command-failed': { reason: 'o comando de notificação falhou', advice: 'Confira o RALPH_NOTIFY_CMD.' },
};
const HTTP_CAUSES = { 401: 'key-refused', 403: 'key-refused', 404: 'workflow-not-found' };

export const reasonOf = (cause) => CAUSES[cause].reason;
export const explain = (cause) => `${CAUSES[cause].reason}. ${CAUSES[cause].advice}`;

/** Nobody received it. */
export const failed = (cause, count) => ({ failure: cause, causes: Array(count).fill(cause), isConfirmed: false });
/** Accepted by the webhook, that did not tell what the channels said. */
export const unconfirmed = (count) => ({ failure: null, causes: Array(count).fill(null), isConfirmed: false });

/** In doubt, it failed: a repeated notification is better than a lost one. */
function causeOf(results, index) {
  const [result, ...others] = results.filter((candidate) => candidate?.index === index);
  if (!result || others.length > 0) return 'unknown-error';
  if (result.status === 'accepted') return null;
  const isKnown = result.status === 'refused' && Object.hasOwn(CAUSES, result.cause) && CAUSES[result.cause].isFromChannel;
  return isKnown ? result.cause : 'unknown-error';
}

function parse(text) {
  if (text.trim() === '') return {};
  try {
    return JSON.parse(text);
  } catch {
    return { results: null };
  }
}

/**
 * `causes` follows the order of the recipients: null for who accepted.
 * `failure` is the cause when the whole request failed.
 */
export function readResponse(status, text, count) {
  if (status < 200 || status > 299) return failed(HTTP_CAUSES[status] ?? 'unknown-error', count);
  const results = parse(text)?.results;
  if (results === undefined) return unconfirmed(count);
  if (!Array.isArray(results)) return failed('unknown-error', count);
  return { failure: null, causes: Array.from({ length: count }, (_, index) => causeOf(results, index)), isConfirmed: true };
}
