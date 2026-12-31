// Signs in the files of a project: its architecture, its personal data and its
// roadmap. In doubt there is no answer, and the user is asked.
//
// Each function returns { value, source }: without a value, `source` is empty.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { architecturesOf } from './architectures.mjs';
import { isRoadmap } from './document.mjs';

/** Dependencies and generated code say nothing about how the project was written. */
const SKIPPED = /^(\..*|node_modules|dist|build|out|coverage|vendor|generated)$/;
/** Where the documents of the harness go when they stay out of Git. */
const HARNESS_FOLDER = '.harness';

const TEST_FILE = /(^|\/)(__?tests__?|__?fixtures__?)\/|\.(spec|test|e2e-spec)\.[jt]sx?$/;

const NOTHING = { value: null, source: [] };

/** Every file, with its path from the root. */
export function listFiles(root, folder = '') {
  let entries;
  try {
    entries = readdirSync(path.join(root, folder), { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .sort((a, b) => (a.name < b.name ? -1 : 1))
    .flatMap((entry) => {
      const file = path.posix.join(folder, entry.name);
      if (entry.isFile()) return [file];
      const isKept = entry.name === HARNESS_FOLDER || !SKIPPED.test(entry.name);
      return entry.isDirectory() && isKept ? listFiles(root, file) : [];
    });
}

const firstMatch = (pattern) => (files) => files.filter((file) => pattern.test(file)).slice(0, 1);

/** Ready for `app` and `health`: Nest and its guides create them in any architecture. */
function findNestModule(files) {
  const module = files.find((file) => {
    const [, prefix, name] = file.match(/^(.*?)([^/]+)\.module\.ts$/) ?? [];
    if (!name || ['app', 'health'].includes(name)) return false;
    return ['controller', 'service'].every((kind) => files.includes(`${prefix}${name}.${kind}.ts`));
  });
  return module ? [module] : [];
}

function findFeatureFolder(files) {
  const folder = files.map((file) => file.match(/^((?:src\/)?features)\/[^/]+\/.+\.[jt]sx?$/)?.[1]).find(Boolean);
  return folder ? [folder] : [];
}

function findLayers(files) {
  const layersIn = (base) => ['components', 'hooks', 'services'].map((name) => `${base}${name}`);
  const hasCode = (folder) => files.some((file) => file.startsWith(`${folder}/`) && /\.[jt]sx?$/.test(file));
  return ['src/', ''].map(layersIn).find((folders) => folders.every(hasCode)) ?? [];
}

/**
 * Architecture → where its typical files are. An `adapters` folder alone is no
 * sign of ports and adapters: projects with use cases have one too.
 */
const SIGNS = {
  'use-cases': firstMatch(/(^|\/)use-cases\/.+\.ts$|\.use-case\.ts$/),
  'ports-and-adapters': firstMatch(/(^|\/)ports\/.+\.ts$|\.port\.ts$/),
  'nest-modules': findNestModule,
  'feature-folders': findFeatureFolder,
  layers: findLayers,
};

export function detectArchitecture(files, preset) {
  const others = files.filter((file) => /.\/package\.json$/.test(file)).map((file) => `${path.dirname(file)}/`);
  const own = files.filter((file) => !TEST_FILE.test(file) && !others.some((folder) => file.startsWith(folder)));
  const found = architecturesOf(preset)
    .map(([value]) => ({ value, source: SIGNS[value]?.(own) ?? [] }))
    .filter(({ source }) => source.length > 0);
  return found.length === 1 ? found[0] : NOTHING;
}

/** The whole name, or its last words: `delivery_address` is one, `email_verified` is not. */
const PERSONAL = /(^|_)(e_?mail|cpf|rg|phone|telefone|celular|whatsapp|address|endereco|birth_?date|date_of_birth|data_(de_)?nascimento)(e?s)?(_(number|address|hash))?$/;
const isPersonal = (name) => PERSONAL.test(name.replace(/([a-z\d])([A-Z])/g, '$1_$2').toLowerCase());

const COLUMN_TYPE = '(?:text|citext|character|n?(?:var)?char\\w*|bytea|jsonb?|date|timestamp\\w*|bigint|int\\w*|numeric)';
const COLUMN = new RegExp(`(?:[(,]|\\badd\\s+(?:column\\s+)?(?:if\\s+not\\s+exists\\s+)?)\\s*["\`[]?(\\w+)["\`\\]]?\\s+${COLUMN_TYPE}\\b`, 'gi');

/** A field with a yes or no is a preference, such as `notifyByEmail`. */
const prismaFields = (text) =>
  [...text.matchAll(/^(?:model|type)\s+\w+\s*\{([^}]*)/gm)].flatMap(([, body]) =>
    [...body.matchAll(/^\s*(\w+)[ \t]+(\w+)/gm)].filter(([, , type]) => type !== 'Boolean').map(([, name]) => name),
  );
const columns = (text) => [...text.replace(/--.*$/gm, '').matchAll(COLUMN)].map(([, name]) => name);

/** The schema is what is valid now: the migrations only answer without one. */
export function detectPersonalData(root, files) {
  const schemas = files.filter((file) => file.endsWith('.prisma'));
  const migrations = files.filter((file) => /(^|\/)(migrations|drizzle)\/.*\.(sql|ts)$/.test(file));
  const [sources, fieldsOf] = schemas.length > 0 ? [schemas, prismaFields] : [migrations, columns];
  for (const file of sources) {
    const fields = [...new Set(fieldsOf(readFileSync(path.join(root, file), 'utf8')))].filter(isPersonal);
    if (fields.length > 0) return { value: true, source: [file], fields };
  }
  // Never "no": the data may be somewhere this does not look.
  return { ...NOTHING, fields: [] };
}

/** With more than one, which is valid is a doubt: `candidates` has them all. */
export function detectRoadmap(root, files) {
  const found = files.filter((file) => /roadmap[^/]*\.md$/i.test(file) && isRoadmap(path.join(root, file)));
  return { ...(found.length === 1 ? { value: found[0], source: found } : NOTHING), candidates: found };
}
