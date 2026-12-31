// Stands in for n8n: writes down what arrives.
// Usage: node fake-webhook.mjs <folder>. The file `reply` there sets the answer:
//   status    of HTTP
//   refused   the cause of each platform, or address, that refuses; the others accept
//   text      the body, in place of the results
//   isSilent  never answers
import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';

const [folder] = process.argv.slice(2);
const file = (name) => path.join(folder, name);

const resultOf = (refused) => ({ platform, to }, index) => {
  const cause = refused[platform] ?? refused[to];
  return cause ? { index, status: 'refused', cause } : { index, status: 'accepted' };
};

const server = createServer(async (request, response) => {
  const chunks = await request.toArray();
  const reply = existsSync(file('reply')) ? JSON.parse(readFileSync(file('reply'), 'utf8')) : {};
  const { status = 200, refused, text = '{}', isSilent = false } = reply;
  const body = JSON.parse(Buffer.concat(chunks).toString());
  appendFileSync(file('received'), `${JSON.stringify({ status, key: request.headers['x-webhook-key'], body })}\n`);
  if (isSilent) return;
  response.writeHead(status).end(refused ? JSON.stringify({ results: body.recipients.map(resultOf(refused)) }) : text);
});
server.listen(0, '127.0.0.1', () => {
  writeFileSync(file('port.new'), String(server.address().port));
  renameSync(file('port.new'), file('port'));
});
