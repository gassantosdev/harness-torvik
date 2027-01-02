// Which agent runs the next session, when one can take the place of the other.
//
// Called by loop.sh, from the root of the project. <ids> are in order of preference:
//   agent-choice.mjs agents                          the agents of the run, as a JSON list
//   agent-choice.mjs next <ids...>                   prints the one to use now
//   agent-choice.mjs failed <stream> <model> <ids...>   after RALPH_PROVIDER stopped; prints
//     "switch <id>"  another one is available
//     "wait <id>"    only the quota is missing: this one is back first
//     "stop"         nobody can go on
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { agentsOf, loadConfig } from './config.mjs';
import { providerOf } from './providers/index.mjs';

/** Of this project: { <id>: { until, isQuota } }. */
const AWAY_FILE = '.ralph/agents-away.json';
/** When nobody knows when it comes back. */
const RETRY_AFTER_MS = 30 * 60_000;

function readAway() {
  try {
    return existsSync(AWAY_FILE) ? JSON.parse(readFileSync(AWAY_FILE, 'utf8')) : {};
  } catch {
    // Damaged: trying an agent that is away costs one failed call.
    return {};
  }
}

const isAvailable = (away, id) => !away[id] || away[id].until <= Date.now();

/** After a wait, the time that was written down no longer matters. */
export function markBack(id) {
  const { [id]: wasAway, ...others } = readAway();
  if (wasAway) writeFileSync(AWAY_FILE, JSON.stringify(others));
}

const nextAgent = (ids) => ids.find((id) => isAvailable(readAway(), id)) ?? ids[0];

/** The limit of cost is a decision of the user: another agent must not go around it. */
const isOutOfBudget = (text) => text.split('\n').some((line) => /"type":\s*"result"/.test(line) && /"subtype":\s*"error_max_budget/.test(line));

function afterFailure(stream, model, ids) {
  const { id: current, readSession } = providerOf();
  const text = readFileSync(stream, 'utf8');
  if (isOutOfBudget(text)) return 'stop';
  const { isQuota, until } = readSession(text, model);
  const away = { ...readAway(), [current]: { until: (isQuota && until) || Date.now() + RETRY_AFTER_MS, isQuota } };
  writeFileSync(AWAY_FILE, JSON.stringify(away));
  const other = ids.find((id) => id !== current && isAvailable(away, id));
  if (other) return `switch ${other}`;
  const [first] = ids.filter((id) => away[id]?.isQuota).sort((a, b) => away[a].until - away[b].until);
  return first ? `wait ${first}` : 'stop';
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [command, ...args] = process.argv.slice(2);
  try {
    if (command === 'agents') console.log(JSON.stringify(agentsOf(loadConfig())));
    else if (command === 'next') console.log(nextAgent(args));
    else if (command === 'failed') console.log(afterFailure(args[0], args[1], args.slice(2)));
    else throw new Error('uso: agent-choice.mjs <agents|next|failed>');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
