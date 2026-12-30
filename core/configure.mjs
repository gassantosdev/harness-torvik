// `vik config`: shows the answers and changes one at a time.
import { readFileSync, writeFileSync } from 'node:fs';

import { askQuestion, QUESTIONS, showValue } from './config-questions.mjs';
import { CONFIG_FILE, loadConfig } from './config.mjs';
import { detectProject } from './detect.mjs';
import { Cancelled, openTerminal } from './terminal.mjs';

async function main() {
  // Only a valid file can be changed here.
  loadConfig();
  const { ask } = openTerminal();
  const detected = detectProject(process.cwd());
  for (;;) {
    // The file as the user wrote it, without the defaults.
    const config = JSON.parse(readFileSync(CONFIG_FILE, 'utf8'));
    console.log('');
    QUESTIONS.forEach((question, index) =>
      console.log(`${String(index + 1).padStart(3)}) ${question.name.padEnd(24)} ${showValue(question, config)}`),
    );
    const answer = await ask(
      '\nNúmero do que alterar (vazio termina)',
      '',
      (text) => text === '' || (/^\d+$/.test(text) && QUESTIONS[text - 1] !== undefined) || `Responda de 1 a ${QUESTIONS.length}.`,
    );
    if (answer === '') return;
    const question = QUESTIONS[answer - 1];
    const changed = await askQuestion(ask, question, config, detected);
    writeFileSync(CONFIG_FILE, `${JSON.stringify(changed, null, 2)}\n`);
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
