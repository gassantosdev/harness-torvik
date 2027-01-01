// The features that the user knows are not approved, from the list shown before
// the run. Without the approval they stay out, with no question and no failure.
import { existsSync, readFileSync } from 'node:fs';

import { isApproved } from './document.mjs';

export const LEFT_OUT_VARIABLE = 'RALPH_LEFT_OUT';

export class LeftOut {
  known = new Set(JSON.parse(process.env[LEFT_OUT_VARIABLE] || '[]'));
  /** Name and title of the ones that did stay out, and of what depends on them. */
  out = new Map();

  /** Still a draft: approved before its turn, it runs. */
  isExpected({ name, doc }) {
    return this.known.has(name) && !(existsSync(doc) && isApproved(readFileSync(doc, 'utf8')));
  }

  take(row) {
    if (!this.isExpected(row)) return false;
    this.out.set(row.name, row.title);
    return true;
  }

  /** It only waits for the ones that stayed out. */
  follow(row, missing) {
    if (missing.every((name) => this.out.has(name))) this.out.set(row.name, row.title);
  }

  except(names) {
    return names.filter((name) => !this.out.has(name));
  }

  suffix() {
    return this.out.size > 0 ? `, sem: ${[...this.out.values()].join(', ')}` : '';
  }

  endText() {
    return `Roadmap concluído${this.suffix()}.`;
  }
}

export function deliveredText({ settled, shown, leftOut }) {
  const count = [...settled].filter(([name, state]) => state === 'delivered' && shown.has(name)).length;
  return `Roadmap concluído: ${count} funcionalidade${count === 1 ? '' : 's'}${leftOut.suffix()}`;
}
