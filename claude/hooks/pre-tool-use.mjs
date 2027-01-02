// PreToolUse: blocks destructive commands and secret access. Exit 2 blocks the call.
import { readFileSync } from 'node:fs';

import { reasonToBlock } from '../../core/guards/tool-call.mjs';

const WRITE_TOOLS = ['Edit', 'Write', 'NotebookEdit'];

const reason = reasonToBlock(() => {
  const { tool_name: tool, tool_input: input = {} } = JSON.parse(readFileSync(0, 'utf8'));
  if (tool === 'Bash') return { command: input.command ?? '' };
  return { file: input.file_path ?? input.notebook_path ?? input.path, isWrite: WRITE_TOOLS.includes(tool) };
});
if (reason) {
  process.stderr.write(`${reason}\n`);
  process.exitCode = 2;
}
