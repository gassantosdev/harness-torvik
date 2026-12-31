// "Execução iniciada", of a roadmap: what will run and what stays out, as far
// as it is known before the first feature. A document on its own comes from
// loop.sh, with only its title.
import { readFileSync } from 'node:fs';

import { isApproved } from './document.mjs';
import { clean, withoutMentions } from './messages.mjs';
import { notify } from './notifications.mjs';
import { inspect } from './roadmap-index.mjs';
import { STOPPED_BY_USER } from './runs.mjs';

const MAX_TITLES = 20;
const MAX_TITLE = 200;
/** For all the titles: Discord refuses more than 2,000, and the rest of the message needs its part. */
const TITLES_BUDGET = 1300;
/** What the workflow may escape for Discord, or gains an invisible character here. */
const TWICE = /[\\*_~`|<>#[\]@]/;

const sizeOf = (character) => character.length * (TWICE.test(character) ? 2 : 1);

/** Cut by the size it has when it arrives, and never in the middle of a character. */
function shorten(title, limit) {
  const characters = [...clean(title)];
  let size = 0;
  const end = characters.findIndex((character) => (size += sizeOf(character)) > limit);
  return end === -1 ? characters.join('') : `${characters.slice(0, end - 1).join('').trimEnd()}…`;
}

function listTitles(titles, room, { limit, mark }) {
  const items = titles.slice(0, room).map((title, index) => `${mark(index + 1)} ${withoutMentions(shorten(title, limit))}`);
  const hidden = titles.length - items.length;
  // Without room for any title, the count already tells.
  return { count: titles.length, items: items.length > 0 && hidden > 0 ? [...items, `e mais ${hidden}`] : items };
}

/** Null when there is nothing to run. What will run has the first places. */
export function describeStart({ runs, out }) {
  if (runs.length === 0) return null;
  const shown = Math.min(runs.length + out.length, MAX_TITLES);
  const limit = Math.min(MAX_TITLE, Math.floor(TITLES_BUDGET / shown));
  return {
    runs: listTitles(runs, MAX_TITLES, { limit, mark: (number) => `${number}.` }),
    out: listTitles(out, Math.max(0, MAX_TITLES - runs.length), { limit, mark: () => '•' }),
  };
}

/** Titles, in the order of the roadmap. Out: no approval, skipped by the user, or waiting for one of these. */
function planStart({ rows, base, decisions }) {
  const pending = rows.filter((row) => !['merged', 'delivered'].includes(inspect(row, base).state));
  const lost = new Set();
  // A row only depends on the ones before it.
  for (const { number, name, doc, deps } of pending) {
    const isSkipped = decisions[name]?.action === 'skip';
    if (isSkipped || !isApproved(readFileSync(doc, 'utf8')) || deps.some((dep) => lost.has(dep))) lost.add(number);
  }
  const titlesOf = (isOut) => pending.filter(({ number }) => lost.has(number) === isOut).map(({ title }) => title);
  return { runs: titlesOf(false), out: titlesOf(true) };
}

/** Takes the RoadmapRun, before its first feature. */
export async function announceStart(run) {
  const starting = describeStart(planStart(run));
  if (starting) await notify(run.runId, 'run.started', { starting });
  // The webhook may take 30 seconds, and a signal in the meantime found no loop to stop.
  if (run.isInterrupted) throw new Error(STOPPED_BY_USER);
}
