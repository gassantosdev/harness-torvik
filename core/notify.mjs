// `vik notify`: who receives the notifications of this project.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadConfig } from './config.mjs';
import { deliverPending, sendTest } from './notifications.mjs';
import { addRecipient, cleanAddress, listRecipients, maskAddress, PLATFORMS, removeRecipient } from './recipients.mjs';
import { Cancelled, isYes, isYesNo, openTerminal } from './terminal.mjs';
import { hasDestination } from './webhook.mjs';
import { explain } from './webhook-response.mjs';

const SCOPES = { all: 'todos os avisos', important: 'só quando precisa de você ou termina' };
const NOT_ARRIVED = 'Confira o destinatário e, no n8n, a credencial e a execução do workflow.';
const describe = ({ platform, address, scope }) => `${PLATFORMS[platform].label} ${maskAddress(address)}: ${SCOPES[scope]}`;

async function choose(ask, question, options) {
  console.log(`\n${question}`);
  options.forEach(([, label], index) => console.log(`  ${index + 1}) ${label}`));
  const answer = await ask('Escolha', '1', (text) => options[text - 1] !== undefined || `Responda de 1 a ${options.length}.`);
  return options[answer - 1][0];
}

/** Says what happened. Returns { cause, isConfirmed }, or null when there is nowhere to send it. */
async function test(root, recipient) {
  if (!hasDestination()) {
    console.log('Ainda não dá para testar. Configure o webhook com `vik config` e volte ao `vik notify`.');
    return null;
  }
  const result = await sendTest(root, path.basename(root), recipient);
  if (result.cause) console.log(`O teste não foi entregue: ${explain(result.cause)}`);
  else if (result.isConfirmed) console.log('O canal aceitou a mensagem de teste.');
  else console.log('Mensagem de teste enviada, mas o canal não confirmou.');
  return result;
}

const hasArrived = async (ask) => isYes(await ask('Chegou? (s/n)', 's', isYesNo));

/** Asks again until the test arrives or the user gives up. */
export async function register(ask, root) {
  for (;;) {
    const platform = await choose(ask, 'Por onde quer receber?', Object.entries(PLATFORMS).map(([name, { label }]) => [name, label]));
    const { hint } = PLATFORMS[platform];
    const text = await ask(hint, '', (value) => cleanAddress(platform, value) !== null || `Valor inválido. ${hint}.`);
    const scope = await choose(ask, 'Quais avisos?', Object.entries(SCOPES));
    const recipient = { platform, address: cleanAddress(platform, text), scope };
    const id = addRecipient(root, recipient);
    const result = await test(root, recipient);
    const isAccepted = result?.cause === null;
    if (isAccepted && (await hasArrived(ask))) return console.log(`Cadastrado: ${describe(recipient)}`);
    if (isAccepted) console.log(NOT_ARRIVED);
    // For the other causes, another recipient would fail as well.
    const mayBeWrong = isAccepted || result?.cause === 'invalid-recipient';
    if (!mayBeWrong || !isYes(await ask('Corrigir o destinatário? (s/n)', 's', isYesNo)))
      return console.log(`Destinatário mantido sem confirmação: ${describe(recipient)}. Teste de novo com \`vik notify\`.`);
    removeRecipient(id);
  }
}

async function main(root) {
  const { projectId } = loadConfig(root);
  const { ask } = openTerminal();
  for (;;) {
    const recipients = listRecipients(root);
    console.log(recipients.length === 0 ? '\nNinguém recebe os avisos deste projeto.' : '\nRecebem os avisos deste projeto:');
    for (const recipient of recipients) console.log(`  ${describe(recipient)}`);
    const action = await choose(ask, 'O que fazer?', [
      ['leave', 'Sair'],
      ['add', 'Adicionar'],
      ...(recipients.length > 0 ? [['test', 'Enviar um teste'], ['remove', 'Remover']] : []),
    ]);
    if (action === 'leave') break;
    if (action === 'add') await register(ask, root);
    else {
      const id = await choose(ask, 'Qual?', recipients.map((recipient) => [recipient.id, describe(recipient)]));
      if (action === 'remove') removeRecipient(id);
      else {
        const result = await test(root, recipients.find((recipient) => recipient.id === id));
        if (result?.cause === null && !(await hasArrived(ask))) console.log(NOT_ARRIVED);
      }
    }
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
