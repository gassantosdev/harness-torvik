// The names that people read, apart from the ones of files and branches.
import path from 'node:path';

/** The ones usual in names of applications. Any other goes in `name`, in the configuration. */
const ACRONYMS = /\b(ai|api|b2b|b2c|bi|cms|crm|erp|ia|iot|pdv|rh|saas|sms|ti|ui)\b/gi;

/** Only the first letter: the rest stays as the user wrote it. */
export const capitalize = (text) => text.replace(/^\p{Ll}/u, (letter) => letter.toLocaleUpperCase('pt-BR'));

export const nameFromFile = (name) => capitalize(name.replace(/[-_]+/g, ' ').trim());

/** `sindico-ia` becomes "Sindico IA". */
export const projectNameOf = ({ name }, root) =>
  name ?? nameFromFile(path.basename(root)).replace(ACRONYMS, (acronym) => acronym.toUpperCase());
