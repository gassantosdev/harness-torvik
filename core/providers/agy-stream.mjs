// The stream of Antigravity CLI, in the format of Claude Code.
const TOOLS = {
  run_command: ['Bash', ({ CommandLine }) => ({ command: CommandLine })],
  read_file: ['Read', ({ Path }) => ({ file_path: Path })],
  write_file: ['Write', ({ Path }) => ({ file_path: Path })],
  edit_file: ['Edit', ({ Path }) => ({ file_path: Path })],
  invoke_subagent: ['Agent', ({ Role }) => ({ subagent_type: Role })],
};

function parse(line) {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}

/** `agy` links files by their path on this machine, and the answer goes to the pull request. */
const withoutLocalLinks = (text) => text.replace(/\[([^\]]+)\]\(file:\/\/[^)]*\)/g, (_, name) => `\`${name.replaceAll('`', '')}\``);

/** The structured error that `agy` writes on stderr. */
export function readError(stderr) {
  const line = stderr.split('\n').findLast((text) => text.startsWith('AGY_ERROR: '));
  return line ? parse(line.slice('AGY_ERROR: '.length)) : null;
}

/** Takes each line and gives the events of the common format. */
export class AgyStream {
  conversation = null;
  #step = null;
  /** Text of the step that is open, and how much of it was already given. */
  #text = '';
  #given = 0;
  #last = '';
  #result = null;

  read(line) {
    const { event, conversation_id: id, step_update: step, result } = parse(line) ?? {};
    if (event === 'init') this.conversation = id;
    if (event === 'result') this.#result = result;
    return event === 'step_update' ? this.#readStep(step) : [];
  }

  #readStep(step) {
    const parent = this.conversation && step.conversation_id !== this.conversation ? step.conversation_id : null;
    const message = (block) => ({ type: 'assistant', parent_tool_use_id: parent, message: { content: [block] } });
    if (step.step_type === 'agent_response') {
      if (parent) return [];
      const text = this.#takeText(step);
      return text ? [message({ type: 'text', text })] : [];
    }
    if (step.state !== 'ACTIVE' || !step.tool_name) return [];
    const [name, inputOf] = TOOLS[step.tool_name] ?? [step.tool_name, () => ({})];
    return [message({ type: 'tool_use', name, input: inputOf(step.tool_info?.parameters ?? {}) })];
  }

  /** Whole lines only: a task marker may come in pieces. */
  #takeText({ step_index: index, text_delta: delta = '', state }) {
    if (index !== this.#step) this.#open(index);
    this.#text += delta;
    if (this.#text.trim()) this.#last = this.#text;
    const end = state === 'ACTIVE' ? this.#text.lastIndexOf('\n') + 1 : this.#text.length;
    const text = this.#text.slice(this.#given, end);
    this.#given = Math.max(this.#given, end);
    return text;
  }

  #open(index) {
    this.#step = index;
    this.#text = '';
    this.#given = 0;
  }

  /** It ends well, and says nothing, when a tool had no permission. */
  get isCut() {
    return this.#result?.status === 'SUCCESS' && !this.#last.trim() && !this.#result.response?.trim();
  }

  /** The last event, or null when the session was killed. The answer is the last message, as in Claude Code. */
  end(stderr) {
    if (!this.#result) return null;
    const { status, response, error, usage } = this.#result;
    const isError = status !== 'SUCCESS' || this.isCut;
    return {
      type: 'result',
      is_error: isError,
      api_error_status: readError(stderr)?.error_code ?? null,
      result: isError ? error || stderr.trim() || `a sessão terminou com ${status}` : withoutLocalLinks(this.#last || response),
      session_id: this.conversation,
      // No cost in dollars: it stays unknown.
      usage,
    };
  }
}
