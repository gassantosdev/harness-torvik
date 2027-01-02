// The command is `tvk`, or `torvik`. No text teaches the old name.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { COMMANDS, helpText } from '../core/commands.mjs';
import { ROOT } from './support.mjs';

const OLD_NAME = /\bvik\b/i;
const { bin } = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

const linesWithOldName = (folder) =>
  readdirSync(path.join(ROOT, folder), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name))
    .flatMap((file) =>
      readFileSync(file, 'utf8')
        .split('\n')
        .filter((line) => OLD_NAME.test(line))
        .map((line) => ({ file: path.relative(ROOT, file), line })),
    );

describe('nome do comando', () => {
  it('a instalação cria só tvk e torvik, e os dois abrem a mesma ajuda', () => {
    assert.deepEqual(Object.keys(bin).sort(), ['torvik', 'tvk']);
    const folder = mkdtempSync(path.join(tmpdir(), 'harness-bin-'));
    try {
      for (const [name, target] of Object.entries(bin)) {
        const command = path.join(folder, name);
        symlinkSync(path.join(ROOT, target), command);
        const { status, stdout } = spawnSync(command, ['help'], { encoding: 'utf8' });
        assert.equal(status, 0);
        assert.equal(stdout.trimEnd(), helpText());
      }
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it('a ajuda ensina o nome novo', () => {
    assert.ok(helpText().startsWith('Comandos (tvk ou torvik):'));
    for (const [usage] of COMMANDS) assert.match(usage, /^tvk( |$)/);
  });

  it('comando desconhecido sugere a ajuda com o nome novo', () => {
    const { status, stderr } = spawnSync('node', [path.join(ROOT, bin.torvik), 'wtach'], { encoding: 'utf8' });
    assert.equal(status, 1);
    assert.match(stderr, /Comando desconhecido: wtach\n\nComandos \(tvk ou torvik\):\n {2}tvk /);
  });

  it('o nome antigo só existe no bloqueio do agente', () => {
    const found = ['bin', 'core', 'claude', 'agy', 'presets'].flatMap(linesWithOldName);
    assert.deepEqual(found.map(({ file }) => file), ['core/guards/commands.mjs']);
    assert.match(found[0].line, /const program = /);
  });

  it('o README não cita o nome antigo', () => {
    assert.doesNotMatch(readFileSync(path.join(ROOT, 'README.md'), 'utf8'), OLD_NAME);
  });
});
