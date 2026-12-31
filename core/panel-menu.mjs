// The menus of the panel: what to do with a feature that failed or that waits
// for approval. It knows the keys and the texts; the panel draws and acts.

const RETRY = [
  ['c', 'continue', 'continuar'],
  ['o', 'guide', 'continuar com orientação'],
  ['r', 'restart', 'recomeçar a fase'],
];
const LEAVE = [
  ['p', 'skip', 'pular'],
  ['s', 'exit', 'sair'],
];
const OPTIONS = { failure: [...RETRY, ...LEAVE], approval: LEAVE, end: RETRY };
const ESCAPE = '\x1b';

const textOf = (options) => options.map(([key, , label]) => `[${key}] ${label}`).join('    ');

function clock(ms) {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return [Math.floor(seconds / 60), seconds % 60].map((part) => String(part).padStart(2, '0')).join(':');
}

export class PanelMenu {
  /** The guidance being written, or null. */
  draft = null;
  /** At the end of the run: the failed feature chosen from the list. */
  selected = null;

  reset() {
    this.draft = null;
    this.selected = null;
  }

  /**
   * One key, or a pasted text. Returns null or { action, guidance?, name? }.
   * `target` is { kind: 'failure' | 'approval' | 'end', names? }.
   */
  press(data, { kind, names = [] }) {
    if (this.draft !== null) return this.write(data);
    const key = data.toLowerCase();
    if (kind === 'end') {
      const chosen = names.length === 1 ? names[0] : (names[Number(key) - 1] ?? this.selected);
      if (chosen !== this.selected && names.length > 1) {
        this.selected = chosen;
        return null;
      }
      this.selected = chosen;
      if (!chosen) return null;
    }
    const action = OPTIONS[kind].find(([option]) => option === key)?.[1];
    if (!action) return null;
    if (action !== 'guide') return { action, name: this.selected };
    this.draft = '';
    return null;
  }

  /** One read may bring several keys, or a pasted text with several lines. */
  write(data) {
    if (data === ESCAPE) this.draft = null;
    if (data.startsWith(ESCAPE)) return null;
    const isSent = /[\r\n]$/.test(data);
    for (const character of data.replace(/[\r\n]+$/, '')) {
      if (character === '\x7f' || character === '\b') this.draft = [...this.draft].slice(0, -1).join('');
      else this.draft += character < ' ' ? ' ' : character;
    }
    const guidance = this.draft.trim();
    if (!isSent || !guidance) return null;
    this.draft = null;
    return { action: 'guide', guidance, name: this.selected };
  }

  draftLines(width) {
    const room = Math.max(20, width - 4);
    return ['Escreva a orientação para o agente:', `> ${[...this.draft].slice(-room).join('')}▌`, '[Enter] enviar    [Esc] voltar'];
  }

  /** While the run waits for the answer. */
  questionLines({ kind, deadline }, width) {
    if (this.draft !== null) return this.draftLines(width);
    const wait =
      deadline === null
        ? 'Contagem cancelada: a execução espera a sua resposta.'
        : `Sem resposta, segue adiante em ${clock(deadline - Date.now())}. Qualquer tecla cancela a contagem.`;
    // Two lines: they have to fit a narrow terminal.
    return [...(kind === 'failure' ? [textOf(RETRY)] : []), `${textOf(LEAVE)}    [q] fechar o painel`, wait];
  }

  /** After the run: tries again what failed. The keys choose by name, and the screen shows the title. */
  endLines(failures, width) {
    if (this.draft !== null) return this.draftLines(width);
    if (failures.length > 1 && !this.selected)
      return ['Escolha qual tentar de novo:', ...failures.map(({ title }, index) => `[${index + 1}] ${title}`), '[q] fechar'];
    const { title } = failures.find(({ name }) => name === this.selected) ?? failures[0];
    return [`Tentar ${title} de novo:`, `${textOf(RETRY)}    [q] fechar`];
  }
}
