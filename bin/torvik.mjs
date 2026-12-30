#!/usr/bin/env node
import { readFileSync } from 'node:fs';

const { engines } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const [major, minor] = engines.node.match(/\d+/g).map(Number);
const [currentMajor, currentMinor] = process.versions.node.split('.').map(Number);

if (currentMajor < major || (currentMajor === major && currentMinor < minor)) {
  console.error(`O Torvik precisa do Node ${major}.${minor} ou mais novo. Este é o ${process.versions.node}.`);
  process.exitCode = 1;
} else {
  try {
    // After the check: an old Node could not even load it.
    const { main } = await import('../core/cli.mjs');
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
