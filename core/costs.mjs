// What a document cost, per phase, adding every run.
//
// Called by loop.sh, from the root of the project:
//   costs.mjs <document>
import { fileURLToPath } from 'node:url';

import { database } from './database.mjs';

export const money = (value) => `US$ ${value.toFixed(2)}`;

function clock(ms) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return [Math.floor(seconds / 60), seconds % 60].map((part) => String(part).padStart(2, '0')).join(':');
}

const readSessions = (root, doc) =>
  database()
    .prepare(
      `SELECT phases.number AS phase, steps.kind, steps.cost_usd AS usd, steps.ended_at - steps.started_at AS ms
       FROM steps JOIN attempts ON attempts.id = steps.attempt_id JOIN phases ON phases.id = attempts.phase_id
       JOIN features ON features.id = phases.feature_id JOIN projects ON projects.id = features.project_id
       WHERE projects.root = ? AND features.doc = ? AND steps.kind <> 'check' AND steps.ended_at IS NOT NULL
       ORDER BY phases.number`,
    )
    .all(root, doc);

function line(label, sessions) {
  const sum = (kind) =>
    sessions.filter((session) => !kind || session.kind === kind).reduce((total, { usd }) => total + (usd ?? 0), 0);
  return [
    label.padEnd(8),
    String(sessions.filter(({ kind }) => kind === 'implement').length).padStart(10),
    money(sum('implement')).padStart(15),
    money(sum('review')).padStart(13),
    money(sum()).padStart(13),
    clock(sessions.reduce((total, { ms }) => total + ms, 0)).padStart(8),
  ].join('');
}

export function costTable(root, doc) {
  const sessions = readSessions(root, doc);
  if (sessions.length === 0) return ['Custo: nenhuma sessão registrada.'];
  const unknown = sessions.filter(({ usd }) => usd === null).length;
  return [
    `Custo de ${doc} (todas as execuções)`,
    'Fase    Tentativas  Implementação      Revisão        Total   Tempo',
    ...[...Map.groupBy(sessions, ({ phase }) => phase)].map(([phase, items]) => line(String(phase), items)),
    line('Total', sessions),
    ...(unknown > 0 ? [`${unknown} sessão(ões) sem custo informado: o total está incompleto.`] : []),
    'Valores estimados pelo Claude Code; não são a fatura.',
  ];
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    console.log(costTable(process.cwd(), process.argv[2]).join('\n'));
  } catch (error) {
    console.error(`[banco] ${error.message}`);
    process.exitCode = 1;
  }
}
