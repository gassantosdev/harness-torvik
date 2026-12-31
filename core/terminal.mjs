// Questions in the terminal, for the menu, `vik init` and `vik config`.
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';

export const isYesNo = (value) => /^(s|sim|n|não|nao)$/i.test(value) || 'Responda s ou n.';
export const isYes = (value) => /^s/i.test(value);

/** The user gave up, with Ctrl+C or the end of the input. */
export class Cancelled extends Error {}

/** The screen, that can stop showing what is typed. */
function createScreen() {
  const screen = new Writable({
    write(chunk, _, done) {
      if (!screen.isHidden) process.stdout.write(chunk);
      done();
    },
  });
  screen.isHidden = false;
  Object.defineProperty(screen, 'columns', { get: () => process.stdout.columns });
  return screen;
}

export function openTerminal() {
  const screen = createScreen();
  // Without a history, the arrow up cannot bring back a key.
  const terminal = createInterface({ input: process.stdin, output: screen, terminal: process.stdout.isTTY === true, historySize: 0 });
  const cancelled = new Promise((_, reject) =>
    terminal.on('SIGINT', () => reject(new Cancelled('Cancelado.'))),
  );
  // Only an open question listens to it.
  cancelled.catch(() => {});
  // Lines already received still answer after the input ends.
  let isClosed = false;
  terminal.on('close', () => (isClosed = true));
  const lines = terminal[Symbol.asyncIterator]();

  function show(text) {
    terminal.setPrompt(text);
    if (isClosed) process.stdout.write(text);
    else terminal.prompt();
  }

  async function readLine() {
    const { value, done } = await Promise.race([lines.next(), cancelled]);
    if (done) throw new Cancelled('Cancelado.');
    return value.trim();
  }

  /**
   * Repeats the question until `validate` returns true: anything else is the
   * message shown. Enter keeps the default.
   */
  async function ask(question, fallback, validate) {
    for (;;) {
      show(`${question}${fallback ? ` [${fallback}]` : ''}: `);
      const answer = (await readLine()) || fallback;
      const result = validate(answer);
      if (result === true) return answer;
      console.log(result || 'Este campo é obrigatório.');
    }
  }

  /** For a secret: what is typed does not appear. Accepts an empty answer. */
  async function askHidden(question) {
    show(`${question}: `);
    screen.isHidden = true;
    try {
      return await readLine();
    } finally {
      screen.isHidden = false;
      if (process.stdout.isTTY) process.stdout.write('\n');
    }
  }
  return { ask, askHidden, close: () => terminal.close() };
}
