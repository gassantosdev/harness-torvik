#!/usr/bin/env node
// Stands in for `agy` in the tests of the loop: same arguments and stream, no quota.
// FAKE_AGY: `silent` cuts the first session, as a command without permission
// does; `limit` ends the quota once; `broken` leaves the build failing.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';

const args = process.argv.slice(2);
const calls = `${process.env.FAKE_RUNS}.agy`;
const print = (event) => console.log(JSON.stringify(event));
const callsBefore = existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n').length : 0;

if (args[0] === 'usage') {
  const reset_time = new Date(Date.now() + 3_600_000).toISOString();
  const bucket = (window) => ({ id: `gemini-${window}`, window, remaining_fraction: 0.5, reset_time });
  print({ command: { data: { groups: [{ buckets: [bucket('5h'), bucket('weekly')] }] } } });
  process.exit(0);
}
if (args[0] === 'login') process.exit(0);

appendFileSync(calls, `${JSON.stringify(args)}\n`);
const isProbe = args.at(-1) === 'Responda apenas: ok';
const isReview = args[args.indexOf('--mode') + 1] === 'plan';
const isFirst = callsBefore === 0;
const conversation = 'conversa-1';
const say = (text, state = 'ACTIVE') =>
  print({ event: 'step_update', step_update: { conversation_id: conversation, step_index: 1, state, step_type: 'agent_response', text_delta: text } });
const end = (result) => print({ event: 'result', result: { conversation_id: conversation, usage: { total_tokens: 1234 }, ...result } });

print({ event: 'init', conversation_id: conversation, init: {} });
if (process.env.FAKE_AGY === 'silent' && isFirst) {
  end({ status: 'SUCCESS', response: '' });
} else if (process.env.FAKE_AGY === 'limit' && isFirst) {
  console.error('AGY_ERROR: {"status":"RESOURCE_EXHAUSTED","error_code":429}');
  end({ status: 'ERROR', error: 'sem cota' });
  process.exitCode = 3;
} else {
  if (!isReview && !isProbe) {
    writeFileSync('feature.spec.ts', 'x\n');
    if (process.env.FAKE_AGY === 'broken') writeFileSync('build.flag', '');
  }
  say(isReview ? 'APRO' : 'RALPH-TASK 1.');
  say(isReview ? 'VADO' : '1 DONE\npronto', 'DONE');
  end({ status: 'SUCCESS', response: 'x' });
}
