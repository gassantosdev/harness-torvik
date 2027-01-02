// PostToolUse: lints only the edited file. Exit 2 sends the errors back to the agent.
import { readFileSync } from 'node:fs';

import { lintProblem } from '../../core/guards/lint.mjs';

const { tool_input: input = {} } = JSON.parse(readFileSync(0, 'utf8'));
const problem = lintProblem(input.file_path);
if (problem) {
  process.stderr.write(problem);
  process.exitCode = 2;
}
