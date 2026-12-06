import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { DemoSessions } from '../starter-kit/demo-sessions.js';
import { createDemoServer } from '../starter-kit/auth-server.js';

test('repeated logins reuse bounded sessions, refresh expiry and keep other clients authenticated', () => {
  let now = 0;
  const sessions = new DemoSessions({ maxSessions: 2, ttlMs: 10, clock: () => now });
  const alice = sessions.login('alice').token;
  const bob = sessions.login('bob').token;
  for (let i = 0; i < 20000; i++) assert.equal(sessions.login('alice').token, alice);
  assert.equal(sessions.sessions.size, 2); assert.equal(sessions.users.size, 2);
  assert.equal(sessions.login('charlie'), undefined);
  assert.equal(sessions.login('bob').token, bob); // Existing users can log in at capacity.
  now = 5; assert.equal(sessions.login('alice').token, alice);
  now = 10;
  assert.equal(sessions.get(bob), undefined);
  assert.equal(sessions.get(alice).username, 'alice');
  const charlie = sessions.login('charlie').token;
  now = 15;
  assert.equal(sessions.get(alice), undefined);
  assert.equal(sessions.get(charlie).username, 'charlie');
  assert.notEqual(sessions.login('alice').token, alice); // Expired credentials do not revive.
  assert.equal(sessions.sessions.size, 2);
});

test('expiry pruning frees capacity in order after refreshes, without inspecting every live session', () => {
  let now = 0;
  const sessions = new DemoSessions({ maxSessions: 3, ttlMs: 10, clock: () => now });
  const alice = sessions.login('alice');
  now = 1; sessions.login('bob');
  now = 2; sessions.login('charlie');
  now = 3; sessions.login('alice');
  now = 11; assert.ok(sessions.login('dave'));
  assert.deepEqual([...sessions.users.keys()].sort(), ['alice', 'charlie', 'dave']);
  now = 13; sessions.login('eve');
  assert.equal(sessions.get(alice.token), undefined);
  assert.deepEqual([...sessions.users.keys()].sort(), ['dave', 'eve']);
  let inspected = 0;
  for (const session of sessions.sessions.values()) {
    const expires = session.expires;
    Object.defineProperty(session, 'expires', { get: () => { inspected++; return expires; } });
  }
  sessions.prune(now);
  assert.equal(inspected, 1);
  now = 100; sessions.prune(now);
  assert.equal(sessions.sessions.size, 0); assert.equal(sessions.users.size, 0);
});

test('demo HTTP login supports shared users, cookie/bearer auth, expiry and bounded unique-user rejection', async t => {
  let now = 0;
  const sessions = new DemoSessions({ maxSessions: 2, ttlMs: 10000, clock: () => now });
  const server = createDemoServer({ sessions });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const url = `http://127.0.0.1:${server.address().port}`;
  const login = (username, password = 'demo-password') => fetch(url + '/api/login', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, password }),
  });
  const responses = await Promise.all(Array.from({ length: 20 }, () => login('demo-user-1')));
  const tokens = await Promise.all(responses.map(async response => {
    assert.equal(response.status, 200);
    const token = (await response.json()).access_token;
    assert.match(response.headers.get('set-cookie'), new RegExp(`loadstride_demo=${token}`));
    return token;
  }));
  assert.equal(new Set(tokens).size, 1);
  const profile = await fetch(url + '/api/me', { headers: { authorization: 'Bearer ' + tokens[0] } });
  assert.equal(profile.status, 200); assert.equal((await profile.json()).username, 'demo-user-1');
  const cart = await fetch(url + '/api/cart', { method: 'POST', headers: { cookie: 'loadstride_demo=' + tokens[0] }, body: '{}' });
  assert.equal(cart.status, 201); await cart.text();
  const second = await login('demo-user-2'); assert.equal(second.status, 200); await second.text();
  const full = await login('demo-user-3'); assert.equal(full.status, 503);
  assert.match((await full.json()).error, /active-user session limit/);
  for (const [username, password] of [['demo-user-1', 'wrong'], [['demo-user-1'], 'demo-password']]) {
    const response = await login(username, password); assert.equal(response.status, 401); await response.text();
  }
  assert.equal(sessions.sessions.size, 2);
  now = 10000;
  const expired = await fetch(url + '/api/me', { headers: { authorization: 'Bearer ' + tokens[0] } });
  assert.equal(expired.status, 401); await expired.text();
  const replacement = await login('demo-user-3'); assert.equal(replacement.status, 200); await replacement.text();
  assert.equal(sessions.sessions.size, 1); assert.equal(sessions.users.size, 1);
});
