// Refuses to run when a variable of protect.localEnv points outside this
// machine. Never prints a value: it usually carries a password.
//
// Usage (called by loop.sh only):
//   node core/local-env.mjs
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadConfig } from './config.mjs';

const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]'];
/** Files the tools load by themselves on a development machine. */
export const isEnvFile = (name) => /^\.env(\.|$)/.test(name) && !/example|sample|production/.test(name);

export function isLocalUrl(value) {
  try {
    const url = new URL(value);
    // Postgres lets `?host=` replace the host of the address.
    return LOCAL_HOSTS.includes(url.hostname) && !url.searchParams.has('host');
  } catch {
    return false;
  }
}

function definitionsIn(text, name) {
  const pattern = new RegExp(`^\\s*(?:export\\s+)?${name}\\s*=(.*)$`, 'gm');
  return [...text.matchAll(pattern)].map(([, raw]) => {
    const quoted = raw.trim().match(/^(["'])(.*?)\1/);
    return quoted ? quoted[2] : raw.replace(/\s#.*$/, '').trim();
  });
}

const readEnvFiles = (directory) =>
  readdirSync(directory)
    .filter((name) => isEnvFile(name) && existsSync(path.join(directory, name)))
    .map((name) => [name, readFileSync(path.join(directory, name), 'utf8')]);

/** The names without a value anywhere. */
export function findBlank(names, directory, env) {
  const files = readEnvFiles(directory);
  return names.filter((name) => !env[name] && !files.some(([, text]) => definitionsIn(text, name).some(Boolean)));
}

/** Every place that defines the variable must be local: any of them may win. */
export function findRemote(names, directory, env) {
  const files = readEnvFiles(directory);
  return names.flatMap((name) => {
    const sources = [
      ...(env[name] ? [['o ambiente', env[name]]] : []),
      ...files.flatMap(([file, text]) => definitionsIn(text, name).map((value) => [file, value])),
    ];
    if (sources.length === 0) return [`${name} não está definida`];
    return sources
      .filter(([, value]) => !isLocalUrl(value))
      .map(([source]) => `${name} não aponta para esta máquina (${source})`);
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const problems = findRemote(loadConfig().protect.localEnv, process.cwd(), process.env);
    if (problems.length > 0) throw new Error(problems.join('; '));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
