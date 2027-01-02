// The hook of Antigravity CLI, for every event. It answers in JSON and always
// exits 0: `agy` ignores a hook that fails and lets the call through.
import { readFileSync } from 'node:fs';

const WRITE_TOOLS = ['write_file', 'edit_file'];
/** They touch no file by themselves; what a subagent does comes back here. */
const HARMLESS_TOOLS = ['finish', 'wait', 'wait_5_seconds', 'update_steps', 'command_status', 'manage_task', 'invoke_subagent', 'define_subagent', 'manage_subagents', 'send_message', 'search_web'];

const isReview = process.env.TORVIK_ROLE === 'review';

/** What the call does, in the words of the shared guards. */
function readCall({ name, args = {} }) {
  if (name === 'run_command') return { command: String(args.CommandLine ?? '') };
  if (name === 'read_file') return { file: args.Path };
  if (WRITE_TOOLS.includes(name)) return { file: args.Path, isWrite: true };
  return null;
}

async function beforeTool({ toolCall }) {
  const { reasonToBlock } = await import('../../core/guards/tool-call.mjs');
  const { reasonNotAllowed } = await import('../../core/guards/allow-list.mjs');
  const deny = (reason) => ({ decision: 'deny', reason });
  const call = readCall(toolCall);
  if (!call) {
    // manage_task also types into a command that is running.
    const isHarmless = HARMLESS_TOOLS.includes(toolCall.name) && !toolCall.args?.Input;
    return isHarmless ? {} : deny(`Bloqueado pelo harness: a ferramenta ${toolCall.name} não é usada no loop.`);
  }
  if (call.command === undefined && !call.file) return deny('Bloqueado pelo harness: informe o caminho do arquivo.');
  if (isReview && call.isWrite) return deny('Bloqueado pelo harness: o revisor não altera arquivos.');
  const reason = reasonToBlock(() => call);
  if (reason) return deny(reason);
  const notAllowed = call.command === undefined ? null : reasonNotAllowed(call.command, JSON.parse(process.env.TORVIK_ALLOWED), JSON.parse(process.env.TORVIK_DENIED));
  // Empty: the permissions still apply. "allow" would say more than this hook knows.
  return notAllowed ? deny(`Bloqueado pelo harness: ${notAllowed}`) : {};
}

async function afterTool({ toolCall, error }) {
  if (error || !WRITE_TOOLS.includes(toolCall?.name)) return {};
  const { lintProblem } = await import('../../core/guards/lint.mjs');
  const problem = lintProblem(toolCall.args?.Path);
  return problem ? { overwriteResult: `O arquivo foi gravado. ${problem}` } : {};
}

async function onStop({ continuationActive, terminationReason }) {
  if (continuationActive || terminationReason === 'ERROR' || terminationReason === 'USER_CANCELED') return {};
  const { findPendingWork } = await import('../../core/guards/end-checks.mjs');
  const work = findPendingWork();
  return work ? { decision: 'continue', reason: work } : {};
}

const HANDLERS = { PreToolUse: beforeTool, PostToolUse: afterTool, Stop: onStop };

let event = {};
try {
  event = JSON.parse(readFileSync(0, 'utf8'));
  console.log(JSON.stringify(await HANDLERS[event.hookEventName](event)));
} catch (problem) {
  // A broken check must not let the call through. The other events only inform.
  const isGate = !['PostToolUse', 'Stop'].includes(event?.hookEventName);
  console.log(JSON.stringify(isGate ? { decision: 'deny', reason: `Bloqueado pelo harness: falha ao analisar a chamada (${problem.message}).` } : {}));
}
