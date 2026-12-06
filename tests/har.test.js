import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import { importHar } from '../src/har.js';
import { CookieJar } from '../src/cookies.js';
import { run } from '../src/index.js';

const cliPath = fileURLToPath(new URL('../bin/loadstride.js', import.meta.url));
const entry = (url, method = 'GET', extra = {}) => ({ request: { url, method, headers: [], ...extra }, response: { status: 200 } });
const archive = entries => ({ log: { version: '1.2', entries } });
async function cli(args, env = {}) {
  const clean = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('LOADSTRIDE_') && key !== 'TARGET_URL'));
  const child = spawn(process.execPath, [cliPath, ...args], { env: { ...clean, ...env } });
  let stdout = '', stderr = '';
  child.stdout.on('data', c => stdout += c); child.stderr.on('data', c => stderr += c);
  const [code] = await once(child, 'close');
  return { code, stdout, stderr };
}
async function temporary(t) {
  const dir = await mkdtemp(join(tmpdir(), 'loadstride-har-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
async function listen(t, handler) {
  const server = createServer(handler);
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  return `http://127.0.0.1:${server.address().port}`;
}

test('HAR conversion filters traffic and removes known credentials without retaining responses', () => {
  const har = archive([
    entry('https://app.test/login?api_key=RECORDED_QUERY', 'POST', {
      headers: [{ name: 'Cookie', value: 'RECORDED_COOKIE' }, { name: 'Authorization', value: 'RECORDED_AUTH' }, { name: 'Host', value: 'bad' }],
      postData: { mimeType: 'application/json', text: JSON.stringify({ username: 'RECORDED_USER', password: 'RECORDED_PASSWORD', nested: { refresh_token: 'RECORDED_TOKEN' } }) },
    }), entry('https://tracker.test/a'), entry('https://app.test/style.css'), entry('wss://app.test/socket'),
    entry('https://app.test/api', 'OPTIONS'), entry('https://app.test/upload', 'POST', { postData: { mimeType: 'multipart/form-data', params: [{ name: 'file', fileName: 'a' }] } }),
    entry('https://app.test/compressed', 'POST', { headers: [{ name: 'Content-Encoding', value: 'gzip' }], postData: { mimeType: 'application/json', text: '{}' } }),
  ]);
  har.log.entries[0].response.content = { text: 'RECORDED_RESPONSE_SECRET' };
  const result = importHar(har, { host: 'app.test' });
  assert.equal(result.summary.imported, 1);
  assert.deepEqual(result.summary.skipped, { 'other host': 1, 'static/non-API resource': 1, 'unsupported protocol': 1, 'browser preflight': 1, 'binary/multipart body': 1, 'compressed request body': 1 });
  assert.doesNotMatch(result.source, /RECORDED_/);
  assert.match(result.source, /LOADSTRIDE_USERNAME/);
  assert.match(result.source, /LOADSTRIDE_PASSWORD/);
  assert.match(result.source, /redirect: 'manual'/);
  assert.equal(importHar(archive([entry('https://app.test/')]), { host: 'app.test:443' }).summary.imported, 1);
  for (const settings of [{}, { host: 'app.test/path' }, { host: 'app.test\\path' }, { host: 'app.test', login: 'bad' },
    { host: 'app.test', login: 'once-per-vu' }, { host: 'app.test', loginSteps: 2 }, { host: 'app.test', tokenPath: 'token' }]) {
    assert.throws(() => importHar(archive([entry('https://app.test/')]), settings));
  }
});

test('cookie sessions enforce host, path, secure, expiry, prefixes, and bounded storage', () => {
  const jar = new CookieJar();
  jar.store('https://app.test/login', ['sid=one; Path=/; Secure', 'scoped=two; Path=/api', 'bad=three; Domain=other.test', '__Host-nope=x; Secure', 'gone=x; Max-Age=0']);
  assert.equal(jar.header('https://app.test/api/item'), 'scoped=two; sid=one');
  assert.equal(jar.header('http://app.test/apix'), '');
  assert.equal(jar.header('https://sibling.app.test/api'), '');
  jar.store('http://app.test/', ['sid=attacker; Path=/']);
  assert.match(jar.header('https://app.test/'), /sid=one/);
  jar.store('https://app.test/', ['sid=; Path=/; Max-Age=0']);
  assert.equal(jar.header('https://app.test/'), '');
  jar.store('https://app.test/', ['short=x; Max-Age=1'], 1000);
  assert.match(jar.header('https://app.test/', 1500), /short=x/);
  assert.equal(jar.header('https://app.test/', 2000), '');
  jar.clear();
  jar.store('https://a.app.test/', ['parent=x; Domain=app.test']);
  assert.equal(jar.header('https://b.app.test/'), '');
  jar.clear();
  assert.throws(() => jar.store('https://app.test/', Array.from({ length: 301 }, (_, i) => `c${i}=x`)), /limit/);
});

test('generated form and raw bodies preserve encoding and never execute captured source', async t => {
  const dir = await temporary(t);
  const malicious = "'); throw new Error('injected'); //";
  const har = archive([
    entry('https://app.test/form?a=1&a=2', 'POST', { postData: { mimeType: 'application/x-www-form-urlencoded', text: 'username=private-user&password=private-password&item=1&item=2' } }),
    entry('https://app.test/raw', 'POST', { postData: { mimeType: 'text/plain', text: 'private-body' } }),
    entry('https://app.test/json', 'POST', { postData: { mimeType: 'application/json', text: JSON.stringify({ normal: malicious, ['__proto__']: { preserved: true } }) } }),
  ]);
  const { source } = importHar(har, { host: 'app.test' });
  assert.doesNotMatch(source, /private-user|private-password|private-body/);
  const script = join(dir, 'forms.mjs'); await writeFile(script, source);
  const { default: replay } = await import(pathToFileURL(script));
  const requests = [];
  // Values are supplied through the explicit session-value hook instead of env.
  const session = { state: {}, reset() { this.state = { values: { LOADSTRIDE_USERNAME: 'a b', LOADSTRIDE_PASSWORD: 'p&x', LOADSTRIDE_BODY_2: 'replacement' } }; } };
  await replay({ vu: 1, session, check: () => true, http: { request: async (method, url, options) => { requests.push({ method, url, ...options }); return { status: 200 }; } } });
  assert.equal(requests[0].body, 'username=a+b&password=p%26x&item=1&item=2');
  assert.equal(new URL(requests[0].url).search, '?a=1&a=2');
  assert.equal(requests[1].body, 'replacement');
  assert.equal(JSON.parse(requests[2].body).normal, malicious);
  assert.equal(JSON.parse(requests[2].body).__proto__.preserved, true);
});

test('per-VU sessions follow cookie-setting redirects and strip explicit credentials across origins', async t => {
  let leaked;
  const other = await listen(t, (req, res) => { leaked = req.headers.authorization ?? req.headers.cookie; res.end('ok'); });
  const base = await listen(t, (req, res) => {
    if (req.url === '/login') { res.writeHead(302, { 'set-cookie': ['sid=fresh; Path=/', 'pref=ok; Path=/'], location: '/account' }); res.end(); }
    else if (req.url === '/external') { res.writeHead(302, { location: other }); res.end(); }
    else { res.writeHead(req.headers.cookie?.includes('sid=fresh') && req.headers.cookie?.includes('pref=ok') ? 200 : 401); res.end(); }
  });
  const report = await run({ options: { iterations: 1, thresholds: { checks: ['rate==1'] } }, default: async ({ http, check, session }) => {
    check(await http.get(base + '/login'), { 'redirect session works': r => r.status === 200 });
    session.reset();
    check(await http.get(base + '/external', { headers: { authorization: 'secret', cookie: 'secret=1' } }), { 'external response': r => r.status === 200 });
  } });
  assert.equal(report.passed, true);
  assert.equal(report.metrics.http_reqs.count, 2);
  assert.equal(leaked, undefined);
});

test('imported login flows replay with independent cookie/token users and both login patterns', async t => {
  const dir = await temporary(t);
  let authType, logins, accounts;
  const base = await listen(t, async (req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url === '/login') {
      let raw = ''; for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw);
      if (!['alice', 'bob'].includes(body.username) || body.password !== 'fresh-password') { res.writeHead(401); res.end('{}'); return; }
      logins++;
      if (authType === 'cookie') res.setHeader('set-cookie', `sid=${body.username}; Path=/; HttpOnly`);
      res.end(JSON.stringify({ access_token: body.username + '-fresh' }));
    } else {
      const username = new URL(req.url, base).searchParams.get('username');
      const authenticated = authType === 'cookie' ? req.headers.cookie === `sid=${username}` : req.headers.authorization === `Bearer ${username}-fresh`;
      if (!authenticated) res.writeHead(401); else accounts++;
      res.end('{}');
    }
  });
  const recording = join(dir, 'flow.har');
  await writeFile(recording, JSON.stringify(archive([
    entry(base + '/login', 'POST', { postData: { mimeType: 'application/json', text: '{"username":"old-user","password":"old-password"}' } }),
    entry(base + '/account?username=old-user', 'GET', { headers: [{ name: 'Cookie', value: 'sid=old' }, { name: 'Authorization', value: 'Bearer old-token' }] }),
  ])));
  const users = join(dir, 'users.json');
  await writeFile(users, JSON.stringify(['alice', 'bob'].map(username => ({ LOADSTRIDE_USERNAME: username, LOADSTRIDE_PASSWORD: 'fresh-password' }))));
  for (const type of ['cookie', 'token']) for (const login of ['iteration', 'once-per-vu']) {
    authType = type; logins = 0; accounts = 0;
    const script = join(dir, `${type}-${login}.mjs`), reportFile = join(dir, 'report.json');
    const args = ['import', 'har', recording, '--host', new URL(base).host, '--out', script, '--login', login, '--login-steps', '1'];
    if (type === 'token') args.push('--token-path', 'access_token');
    const imported = await cli(args);
    assert.equal(imported.code, 0, imported.stderr);
    assert.doesNotMatch(await readFile(script, 'utf8'), /old-password|old-token|old-user/);
    const result = await cli(['run', script, '--no-env', '--vus', '2', '--iterations', '8', '--json', reportFile], { LOADSTRIDE_USERS_FILE: users });
    assert.equal(result.code, 0, result.stdout + result.stderr);
    const report = JSON.parse(await readFile(reportFile, 'utf8'));
    assert.equal(report.passed, true);
    assert.equal(logins, login === 'iteration' ? 8 : 2);
    assert.equal(accounts, 8);
    assert.equal(report.metrics.http_reqs.count, logins + accounts);
    assert.equal((await cli(args)).code, 2, 'existing script must not be overwritten');
  }
  authType = 'cookie'; logins = 0; accounts = 0;
  await writeFile(users, JSON.stringify([{ LOADSTRIDE_USERNAME: 'alice', LOADSTRIDE_PASSWORD: 'wrong' }]));
  const failed = await cli(['run', join(dir, 'cookie-once-per-vu.mjs'), '--no-env', '--vus', '1', '--iterations', '2'], { LOADSTRIDE_USERS_FILE: users });
  assert.equal(failed.code, 1);
  assert.equal(accounts, 0, 'a failed login must stop protected requests');
  assert.doesNotMatch(failed.stdout + failed.stderr, /old-password|fresh-password/);
});
