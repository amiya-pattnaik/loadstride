// Local demonstration only. These are intentionally public dummy credentials.
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DemoSessions } from './demo-sessions.js';

const page = `<!doctype html><html lang="en"><meta charset="utf-8"><link rel="icon" href="data:,"><title>LoadStride recording demo</title>
<body><h1>LoadStride login recording demo</h1><p>Open DevTools → Network, clear the log, then log in and use both buttons.</p>
<form id="login"><label>Username <input id="username" value="demo-user"></label>
<label>Password <input id="password" type="password" value="demo-password"></label><button>Log in</button></form>
<p><button id="profile">View profile</button> <button id="cart">Add demo item</button></p><pre id="output"></pre>
<script>
async function request(path, body) {
 const response = await fetch(path, body ? {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)} : {});
 document.getElementById('output').textContent = response.status + ' ' + await response.text();
}
document.getElementById('login').onsubmit = e => { e.preventDefault(); request('/api/login', {username:document.getElementById('username').value,password:document.getElementById('password').value}); };
document.getElementById('profile').onclick = () => request('/api/me');
document.getElementById('cart').onclick = () => request('/api/cart', {productId:'demo-product',quantity:1});
</script></body></html>`;

export function createDemoServer({ sessions = new DemoSessions() } = {}) {
  return createServer(async (req, res) => {
    res.setHeader('cache-control', 'no-store');
    if (req.url === '/' && req.method === 'GET') { res.setHeader('content-type', 'text/html; charset=utf-8'); res.end(page); return; }
    res.setHeader('content-type', 'application/json');
    const send = (status, data) => { res.writeHead(status); res.end(JSON.stringify(data)); };
    try {
      if (req.url === '/api/login' && req.method === 'POST') {
        let text = ''; for await (const chunk of req) { text += chunk; if (text.length > 16384) { send(413, { error: 'Request too large' }); return; } }
        const { username, password } = JSON.parse(text);
        if (typeof username !== 'string' || !/^demo-user(?:-\d+)?$/.test(username) || password !== 'demo-password') { send(401, { error: 'Invalid demo credentials' }); return; }
        const session = sessions.login(username);
        if (!session) { send(503, { error: 'Demo active-user session limit reached' }); return; }
        res.setHeader('set-cookie', `loadstride_demo=${session.token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${Math.max(1, Math.floor(sessions.ttlMs / 1000))}`);
        send(200, { access_token: session.token }); return;
      }
      const token = req.headers.authorization?.replace(/^Bearer /, '') ?? /(?:^|;\s*)loadstride_demo=([^;]+)/.exec(req.headers.cookie ?? '')?.[1];
      const session = sessions.get(token);
      if (!session) { send(401, { error: 'Log in first' }); return; }
      if (req.url === '/api/me' && req.method === 'GET') send(200, { username: session.username });
      else if (req.url === '/api/cart' && req.method === 'POST') { req.resume(); send(201, { added: true, username: session.username }); }
      else send(404, { error: 'Unknown demo route' });
    } catch { send(400, { error: 'Invalid demo request' }); }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const port = Number(process.env.LOADSTRIDE_DEMO_PORT ?? 3001);
  if (!Number.isSafeInteger(port) || port < 0 || port > 65535) throw new Error('LOADSTRIDE_DEMO_PORT must be an integer from 0 to 65535');
  const server = createDemoServer();
  server.listen(port, '127.0.0.1', () => console.log(`Recording demo: http://127.0.0.1:${server.address().port} · demo-user / demo-password`));
}
