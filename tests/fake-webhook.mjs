// Stands in for n8n: writes down what arrives.
// Usage: node fake-webhook.mjs <folder>. The file `status` there sets the answer.
import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';

const [folder] = process.argv.slice(2);
const file = (name) => path.join(folder, name);

const server = createServer(async (request, response) => {
  const chunks = await request.toArray();
  const status = existsSync(file('status')) ? Number(readFileSync(file('status'), 'utf8')) : 200;
  const body = JSON.parse(Buffer.concat(chunks).toString());
  appendFileSync(file('received'), `${JSON.stringify({ status, key: request.headers['x-webhook-key'], body })}\n`);
  response.writeHead(status).end('{}');
});
server.listen(0, '127.0.0.1', () => {
  writeFileSync(file('port.new'), String(server.address().port));
  renameSync(file('port.new'), file('port'));
});
