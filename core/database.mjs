// The only module that opens the database: one SQLite file for every project.
import { closeSync, mkdirSync, openSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

const MIGRATIONS_DIR = path.join(import.meta.dirname, 'migrations');
const BUSY = 5;
const BUSY_TIMEOUT_MS = 2000;
const RETRY_LIMIT_MS = 15_000;
const RETRY_WAIT_MS = 50;

export const databaseFile = () =>
  path.join(process.env.XDG_DATA_HOME || path.join(homedir(), '.local/share'), 'torvik/torvik.db');

/** Node 22 and 24 warn that SQLite is experimental, in the middle of the logs. */
function loadSqlite() {
  const { emitWarning } = process;
  process.emitWarning = () => {};
  try {
    return process.getBuiltinModule('node:sqlite');
  } finally {
    process.emitWarning = emitWarning;
  }
}

function pause(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** SQLite's own wait does not cover every case, such as two first uses at once. */
function retryWhileBusy(action) {
  const limit = Date.now() + RETRY_LIMIT_MS;
  for (;;) {
    try {
      return action();
    } catch (error) {
      // The low byte is the code; the rest is a detail of it.
      if ((error.errcode & 0xff) !== BUSY || Date.now() > limit) throw error;
      pause(RETRY_WAIT_MS * (1 + Math.random()));
    }
  }
}

/** All or nothing. The action may run again, so it only touches the database. */
export function transaction(db, action) {
  return retryWhileBusy(() => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = action();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK');
      throw error;
    }
  });
}

/** In order: 001-name.sql, 002-name.sql... One already released never changes. */
export const readMigrations = () =>
  readdirSync(MIGRATIONS_DIR)
    .filter((name) => /^\d{3}-.+\.sql$/.test(name))
    .sort()
    .map((name) => readFileSync(path.join(MIGRATIONS_DIR, name), 'utf8'));

const versionOf = (db) => db.prepare('PRAGMA user_version').get().user_version;

export function migrate(db, migrations = readMigrations()) {
  if (versionOf(db) > migrations.length)
    throw new Error('O banco é de uma versão mais nova do Torvik. Atualize o harness.');
  if (versionOf(db) === migrations.length) return;
  transaction(db, () => {
    for (let version = versionOf(db); version < migrations.length; version += 1) {
      db.exec(migrations[version]);
      db.exec(`PRAGMA user_version = ${version + 1}`);
    }
  });
}

export function openDatabase(file = databaseFile(), migrations = readMigrations()) {
  const { DatabaseSync } = loadSqlite();
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  closeSync(openSync(file, 'a', 0o600));
  return retryWhileBusy(() => {
    const db = new DatabaseSync(file);
    try {
      db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}; PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON`);
      migrate(db, migrations);
      return db;
    } catch (error) {
      db.close();
      throw error;
    }
  });
}

let shared = null;
export const database = () => (shared ??= openDatabase());
