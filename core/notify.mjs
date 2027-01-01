// `tvk notify`: who receives the notifications of this project.
import { fileURLToPath } from 'node:url';

import { loadConfig } from './config.mjs';
import { projectNameOf } from './names.mjs';
import { deliverPending, sendTest } from './notifications.mjs';
import { addRecipients, listRecipients, maskAddress, PLATFORMS, readAddresses, removeRecipient, switchOff, switchOn } from './recipients.mjs';
import { Cancelled, isYes, isYesNo, openTerminal } from './terminal.mjs';
import { hasDestination } from './webhook.mjs';
import { explain } from './webhook-response.mjs';

const SCOPES = { all: 'todos os avisos', important: 'só quando precisa de você ou termina' };
const NOT_ARRIVED = 'Confira o destinatário e, no n8n, a credencial e a execução do workflow.';
const nameOf = ({ platform, address }) => `${PLATFORMS[platform].label} ${maskAddress(address)}`;
const describe = (recipient) => `${nameOf(recipient)}: ${SCOPES[recipient.scope]}${recipient.isEnabled ? '' : ' (desligado)'}`;
const toOptions = (recipients) => recipients.map((recipient) => [recipient.id, describe(recipient)]);

function showOptions(question, options) {
  console.log(`\n${question}`);
  options.forEach(([, label], index) => console.log(`  ${index + 1}) ${label}`));
}

async function choose(ask, question, options) {
  showOptions(question, options);
  const answer = await ask('Escolha', '1', (text) => options[text - 1] !== undefined || `Responda de 1 a ${options.length}.`);
  return options[answer - 1][0];
}

async function chooseMany(ask, question, options) {
  showOptions(question, options);
  const split = (text) => text.split(',').map((item) => item.trim());
  const answer = await ask(
    'Escolha um ou mais, separados por vírgula',
    '1',
    (text) => split(text).every((item) => options[item - 1] !== undefined) || `Responda de 1 a ${options.length}, como 1,2.`,
  );
  return [...new Set(split(answer).map((item) => options[item - 1][0]))];
}

async function askAddresses(ask, platform) {
  const { label, hint, isList } = PLATFORMS[platform];
  const question = `${label}. ${hint}${isList ? '. Para mais de um, separe por vírgula' : ''}`;
  const text = await ask(question, '', (value) => readAddresses(platform, value).problem ?? true);
  return readAddresses(platform, text).addresses;
}

const resultOf = (cause, isConfirmed) => {
  if (cause) return `não entregue: ${explain(cause)}`;
  return isConfirmed ? 'o canal aceitou a mensagem de teste.' : 'mensagem de teste enviada, mas o canal não confirmou.';
};

/** Says what happened to each one. Returns the causes, or null when there is nowhere to send it. */
async function test(root, recipients) {
  if (!hasDestination()) {
    console.log('Ainda não dá para testar. Configure o webhook com `tvk config` e volte ao `tvk notify`.');
    return null;
  }
  const { failure, causes, isConfirmed } = await sendTest(root, projectNameOf(loadConfig(root), root), recipients);
  if (failure) console.log(`O teste não foi entregue: ${explain(failure)}`);
  else recipients.forEach((recipient, index) => console.log(`${nameOf(recipient)}: ${resultOf(causes[index], isConfirmed)}`));
  return causes;
}

/** Returns the IDs that took its place, if the user corrected it. */
async function review(ask, root, recipient, cause) {
  const isAccepted = cause === null;
  if (isAccepted && isYes(await ask(`Chegou em ${nameOf(recipient)}? (s/n)`, 's', isYesNo))) {
    console.log(`Cadastrado: ${describe(recipient)}`);
    return [];
  }
  if (isAccepted) console.log(NOT_ARRIVED);
  // For the other causes, another recipient would fail as well.
  const mayBeWrong = isAccepted || cause === 'invalid-recipient';
  if (!mayBeWrong || !isYes(await ask(`Corrigir ${nameOf(recipient)}? (s/n)`, 's', isYesNo))) {
    console.log(`Destinatário mantido sem confirmação: ${describe(recipient)}. Teste de novo com \`tvk notify\`.`);
    return [];
  }
  const { id, platform, scope } = recipient;
  const addresses = await askAddresses(ask, platform);
  return addRecipients(root, addresses.map((address) => ({ platform, address, scope })), id);
}

/** Tests all of them, and again only the ones that were corrected. */
async function confirm(ask, root, ids) {
  for (let waiting = ids; waiting.length > 0; ) {
    // Read again: one correction may have replaced another.
    const recipients = listRecipients(root).filter(({ id }) => waiting.includes(id));
    const causes = await test(root, recipients);
    waiting = [];
    for (const [index, recipient] of recipients.entries()) waiting.push(...(await review(ask, root, recipient, causes?.[index])));
  }
}

/** Nothing is written before the last answer. */
export async function register(ask, root) {
  const platforms = await chooseMany(ask, 'Por onde quer receber?', Object.entries(PLATFORMS).map(([name, { label }]) => [name, label]));
  const recipients = [];
  for (const platform of platforms) {
    const addresses = await askAddresses(ask, platform);
    const scope = await choose(ask, `Quais avisos por ${PLATFORMS[platform].label}?`, Object.entries(SCOPES));
    recipients.push(...addresses.map((address) => ({ platform, address, scope })));
  }
  await confirm(ask, root, addRecipients(root, recipients));
}

function showRecipients(recipients, enabled) {
  if (recipients.length === 0) console.log('\nNinguém recebe os avisos deste projeto.');
  else if (enabled.length === 0) console.log('\nTodos estão desligados, e ninguém recebe os avisos deste projeto:');
  else console.log('\nRecebem os avisos deste projeto:');
  for (const recipient of recipients) console.log(`  ${describe(recipient)}`);
}

async function main(root) {
  const { projectId } = loadConfig(root);
  const { ask } = openTerminal();
  for (;;) {
    const recipients = listRecipients(root);
    const enabled = recipients.filter(({ isEnabled }) => isEnabled);
    const disabled = recipients.filter(({ isEnabled }) => !isEnabled);
    showRecipients(recipients, enabled);
    const action = await choose(ask, 'O que fazer?', [
      ['leave', 'Sair'],
      ['add', 'Adicionar'],
      ...(enabled.length > 0 ? [['test', 'Enviar um teste a todos']] : []),
      ...(recipients.length > 0 ? [['remove', 'Remover']] : []),
      ...(enabled.length > 0 ? [['off', 'Desligar, sem remover']] : []),
      ...(disabled.length > 0 ? [['on', 'Religar']] : []),
    ]);
    if (action === 'leave') break;
    if (action === 'add') await register(ask, root);
    if (action === 'test') await confirm(ask, root, enabled.map(({ id }) => id));
    if (action === 'remove') removeRecipient(await choose(ask, 'Qual?', toOptions(recipients)));
    if (action === 'off') switchOff(await chooseMany(ask, 'Quem desligar?', toOptions(enabled)));
    if (action === 'on') switchOn(await chooseMany(ask, 'Quem religar?', toOptions(disabled)));
  }
  const problem = await deliverPending(root, projectId);
  if (problem) console.log(`Há avisos esperando: ${explain(problem)}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await main(process.cwd());
    process.exit(0);
  } catch (error) {
    if (!(error instanceof Cancelled)) console.error(error.message);
    process.exit(error instanceof Cancelled ? 0 : 1);
  }
}
