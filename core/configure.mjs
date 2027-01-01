// `tvk config`: shows the answers and changes one at a time. The webhook is not
// in torvik.config.json: it belongs to the machine.
import { readFileSync, writeFileSync } from 'node:fs';

import { askQuestion, QUESTIONS, showValue } from './config-questions.mjs';
import { CONFIG_FILE, loadConfig } from './config.mjs';
import { detectProject } from './detect.mjs';
import { refuseWhileRunning, writeWhileIdle } from './runs.mjs';
import { Cancelled, openTerminal } from './terminal.mjs';
import { askWebhook, describeWebhook } from './webhook-settings.mjs';

const WEBHOOK = { name: 'Webhook dos avisos' };
const root = process.cwd();
const OPTIONS = [...QUESTIONS, WEBHOOK];

async function main() {
  refuseWhileRunning(root);
  // Only a valid file can be changed here.
  loadConfig();
  const terminal = openTerminal();
  const detected = detectProject(root);
  for (;;) {
    // The file as the user wrote it, without the defaults.
    const config = JSON.parse(readFileSync(CONFIG_FILE, 'utf8'));
    console.log('');
    const describe = (option) => (option === WEBHOOK ? describeWebhook() : showValue(option, config));
    OPTIONS.forEach((option, index) =>
      console.log(`${String(index + 1).padStart(3)}) ${option.name.padEnd(24)} ${describe(option)}`),
    );
    const answer = await terminal.ask(
      '\nNúmero do que alterar (vazio termina)',
      '',
      (text) => text === '' || (/^\d+$/.test(text) && OPTIONS[text - 1] !== undefined) || `Responda de 1 a ${OPTIONS.length}.`,
    );
    if (answer === '') return;
    const question = OPTIONS[answer - 1];
    if (question === WEBHOOK) {
      await askWebhook(terminal, (write) => writeWhileIdle(root, write));
      console.log(`Gravado. ${WEBHOOK.name}: ${describeWebhook()}`);
      continue;
    }
    const changed = await askQuestion(terminal.ask, question, config, detected);
    writeWhileIdle(root, () => writeFileSync(CONFIG_FILE, `${JSON.stringify(changed, null, 2)}\n`));
    console.log(`Gravado. ${question.name}: ${showValue(question, changed)}`);
  }
}

try {
  await main();
  process.exit(0);
} catch (error) {
  if (error instanceof Cancelled) console.log('\nCancelado. Só o que já foi gravado vale.');
  else console.error(error.message);
  process.exit(1);
}
