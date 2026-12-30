// Questions in the terminal, for the menu, `vik init` and `vik config`.
import { createInterface } from 'node:readline';

export const isYesNo = (value) => /^(s|sim|n|não|nao)$/i.test(value) || 'Responda s ou n.';
export const isYes = (value) => /^s/i.test(value);

/** The user gave up, with Ctrl+C or the end of the input. */
export class Cancelled extends Error {}

export function openTerminal() {
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  const cancelled = new Promise((_, reject) =>
    terminal.on('SIGINT', () => reject(new Cancelled('Cancelado.'))),
  );
  // Only an open question listens to it.
  cancelled.catch(() => {});
  // Lines already received still answer after the input ends.
  let isClosed = false;
  terminal.on('close', () => (isClosed = true));
  const lines = terminal[Symbol.asyncIterator]();

  /**
   * Repeats the question until `validate` returns true: anything else is the
   * message shown. Enter keeps the default.
   */
  async function ask(question, fallback, validate) {
    for (;;) {
      const text = `${question}${fallback ? ` [${fallback}]` : ''}: `;
      terminal.setPrompt(text);
      if (isClosed) process.stdout.write(text);
      else terminal.prompt();
      const { value, done } = await Promise.race([lines.next(), cancelled]);
      if (done) throw new Cancelled('Cancelado.');
      const answer = value.trim() || fallback;
      const result = validate(answer);
      if (result === true) return answer;
      console.log(result || 'Este campo é obrigatório.');
    }
  }
  return { ask, close: () => terminal.close() };
}
