import { createServer } from 'node:http';
const server = createServer((request, response) => {
  response.writeHead(200, { 'content-type': 'application/json' });
  response.end(JSON.stringify({ ok: true }));
});
server.listen(3000, '127.0.0.1', () => console.log('Demo target: http://127.0.0.1:3000'));
