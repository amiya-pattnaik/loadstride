import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { run } from '../src/index.js';
import { Breakdowns, endpointLabel, breakdownLimit } from '../src/breakdowns.js';
import { consoleReport } from '../src/console-report.js';
import { htmlReport } from '../src/report.js';

async function target(t) {
  const server = createServer((req, res) => {
    const path = new URL(req.url, 'http://localhost').pathname;
    if (path === '/redirect') { res.writeHead(302, { location: '/products/1' }); res.end(); }
    else if (path === '/failure') { res.writeHead(503); res.end('bad'); }
    else if (path === '/disconnect') req.socket.destroy();
    else if (path === '/slow') { const timer = setTimeout(() => res.end('ok'), 500); res.once('close', () => clearTimeout(timer)); }
    else { res.writeHead(req.method === 'POST' ? 201 : 200); res.end('ok'); }
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  return `http://127.0.0.1:${server.address().port}`;
}

test('HTTP endpoint accounting groups query variants, separates methods and names, and preserves aggregate totals', async t => {
  const url = await target(t);
  const report = await run({ options: { iterations: 1 }, default: async ({ http }) => {
    await http.get(url + '/products/1?token=private#fragment');
    await http.get(url + '/products/1?token=another');
    await http.post(url + '/products/1', 'input');
    await http.get(url + '/products/2', { name: '/products/:id' });
    await http.get(url + '/products/3', { name: '/products/:id' });
    await http.get(url + '/failure');
    await http.get(url + '/disconnect');
    await http.get(url + '/slow', { timeout: 20 });
    await http.get(url + '/redirect');
  } });
  assert.equal(report.metrics.http_reqs.count, 9);
  assert.equal(report.metrics.http_req_failed.count, 3);
  const rows = report.endpointResults;
  const query = rows.find(v => v.method === 'GET' && v.name === url + '/products/1');
  assert.equal(query.count, 2); assert.deepEqual(query.statuses, { 200: 2 });
  assert.equal(rows.find(v => v.method === 'POST').count, 1);
  assert.equal(rows.find(v => v.name === '/products/:id').count, 2);
  assert.equal(rows.find(v => v.name.endsWith('/redirect')).count, 1);
  assert.equal(rows.find(v => v.name.endsWith('/disconnect')).failed, 1);
  assert.equal(rows.find(v => v.name.endsWith('/slow')).failed, 1);
  assert.equal(rows.reduce((sum, v) => sum + v.count, 0), 9);
  assert.equal(rows.reduce((sum, v) => sum + v.failed, 0), 3);
  assert.equal(rows.reduce((sum, v) => sum + v.dataReceivedBytes, 0), report.metrics.data_received.bytes);
  for (const value of rows) { assert.equal(value.duration.count, value.count); assert.equal(value.rate, value.count / report.duration); }
  assert.doesNotMatch(JSON.stringify(rows), /private|fragment|token=/);
  assert.equal(endpointLabel('get', 'http://secret:password@example.test/path?token=secret').name, 'http://example.test/path');
  assert.equal(endpointLabel('get', 'not a URL').name, '(invalid URL)');
});

test('transactions preserve returns/errors and isolate checks across parallel VUs, siblings and nested calls', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const report = await run({ options: { vus: 2, iterations: 2, thresholds: { checks: ['rate==1'] } },
    default: async ({ vu, transaction, check }) => {
      if (vu === 1) await transaction('good-vu', async () => { await gate; check(true, { good: Boolean }); });
      else await transaction('bad-vu', async () => { check(false, { bad: Boolean }); release(); });
      const value = await transaction('outer', async () => {
        await Promise.all([
          transaction('good-sibling', async () => { await Promise.resolve(); check(true, { sibling: Boolean }); }),
          transaction('bad-sibling', async () => { await Promise.resolve(); check(false, { sibling: Boolean }); }),
        ]);
        const expected = new Error('caught transaction error');
        await assert.rejects(transaction('caught', () => { throw expected; }), error => error === expected);
        return 42;
      });
      assert.equal(value, 42);
    },
  });
  assert.equal(report.metrics.iterations.count, 2);
  assert.equal(report.metrics.iteration_errors.count, 0);
  assert.equal(report.passed, false); // Explicit checks threshold.
  const rows = Object.fromEntries(report.transactionResults.map(v => [v.name, v]));
  assert.equal(rows['good-vu'].failed, 0); assert.equal(rows['bad-vu'].failed, 1);
  assert.equal(rows['good-sibling'].failed, 0); assert.equal(rows['bad-sibling'].failed, 2);
  assert.equal(rows.caught.failed, 2); assert.equal(rows.outer.failed, 2);
  assert.deepEqual(rows.outer.checks, { passed: 2, failed: 2 });
  assert.equal(rows.outer.duration.count, 2);
  assert.ok(rows.outer.duration.min > 0);
  assert.equal(rows.outer.rate, 2 / report.duration);
});

test('transaction outcome requires explicit checks for HTTP errors and records propagated errors and cancellation', async t => {
  const url = await target(t);
  const report = await run({ options: { iterations: 1 }, default: async ({ http, transaction, check }) => {
    await transaction('unasserted', async () => http.get(url + '/failure'));
    await transaction('asserted', async () => check(await http.get(url + '/failure'), { 'expected 200': r => r.status === 200 }));
    await transaction('throws', () => { throw new Error('transaction error'); });
  } });
  assert.equal(report.transactionResults.find(v => v.name === 'unasserted').failed, 0);
  assert.equal(report.transactionResults.find(v => v.name === 'asserted').failed, 1);
  assert.equal(report.transactionResults.find(v => v.name === 'throws').failed, 1);
  assert.equal(report.metrics.iteration_errors.count, 1); assert.equal(report.passed, false);
  // Abort only once the callback has entered its transaction scope. Very short
  // load windows can expire before any iteration starts on a busy test runner.
  const controller = new AbortController();
  const cancelled = await run({ options: { iterations: 1 },
    default: ({ transaction, sleep }) => transaction('waiting', async () => { controller.abort(); await sleep(10); }),
  }, {}, { signal: controller.signal });
  assert.equal(cancelled.interrupted, true);
  assert.equal(cancelled.transactionResults[0].failed, 1);
  assert.equal(cancelled.transactionResults[0].count, 1);
});

test('bounded labels and scenario merging retain all counts, failures and raw histogram samples including overflow', async () => {
  const a = new Breakdowns(), b = new Breakdowns(), total = new Breakdowns();
  for (let i = 0; i < breakdownLimit + 10; i++) {
    a.request('http', { method: 'GET', name: `/a/${i}` }, 10, 200, 2, false);
    b.request('http', { method: 'GET', name: `/b/${i}` }, 100, 500, 3, true);
    await a.transaction(`a/${i}`, () => {});
    await b.transaction(`b/${i}`, () => {});
  }
  a.request('browser', { method: 'GET', name: '/overflow' }, 10, 0, 0, true);
  total.merge(a); total.merge(b);
  const { endpointResults, transactionResults } = total.summary(2);
  assert.equal(total.endpoints.size, breakdownLimit);
  assert.equal(endpointResults.length, breakdownLimit + 2);
  assert.equal(transactionResults.length, breakdownLimit + 1);
  assert.equal(endpointResults.reduce((sum, v) => sum + v.count, 0), 221);
  assert.equal(endpointResults.reduce((sum, v) => sum + v.failed, 0), 111);
  assert.equal(transactionResults.reduce((sum, v) => sum + v.count, 0), 220);
  const overflow = endpointResults.find(v => v.overflow && v.source === 'http');
  assert.equal(overflow.count, 120); assert.equal(overflow.failed, 110);
  assert.equal(overflow.dataReceivedBytes, 350);
  assert.ok(Math.abs(overflow.duration['p(99)'] - 100) < 0.1);
  assert.ok(Math.abs(overflow.duration.avg - 92.5) < 0.1);
  assert.deepEqual(overflow.statuses, { 200: 10, 500: 110 });
});

test('multiple scenarios keep local breakdowns and merge shared endpoints and transactions', async t => {
  const url = await target(t);
  const report = await run({ options: { scenarios: {
    first: { exec: 'flow', iterations: 2 }, second: { exec: 'flow', iterations: 3 },
  } }, flow: async ({ http, transaction, check }) => transaction('shared', async () => {
    check(await http.get(url + '/products/1'), { ok: r => r.status === 200 });
  }) });
  assert.equal(report.endpointResults.length, 1); assert.equal(report.endpointResults[0].count, 5);
  assert.equal(report.transactionResults[0].count, 5);
  assert.equal(report.transactionResults[0].checks.passed, 5);
  assert.deepEqual(report.scenarios.map(v => v.endpointResults[0].count), [2, 3]);
  assert.equal(report.endpointResults[0].rate, 5 / report.duration);
  assert.equal(report.endpointResults[0].duration.count, report.metrics.http_req_duration.count);
});

test('breakdown reports escape HTML and terminal controls; invalid names and callback shapes fail clearly', async () => {
  const data = new Breakdowns();
  for (const name of ['', ' ', 'x'.repeat(201), '\nunsafe', 42]) {
    assert.throws(() => endpointLabel('GET', 'http://example.test', name), /Metric name/);
    await assert.rejects(data.transaction(name, () => {}), /Metric name/);
  }
  await assert.rejects(data.transaction('valid', null), /callback/);
  const report = await run({ options: { iterations: 1 }, default: ({ transaction }) => transaction('<img src=x onerror=bad>', () => {}) });
  report.endpointResults.push({ source: 'http', method: 'GET', name: '<script>bad</script>', count: 1, rate: 1,
    failed: 0, failureRate: 0, dataReceivedBytes: 0, statuses: { 200: 1 }, duration: report.transactionResults[0].duration });
  const html = htmlReport(report);
  assert.match(html, /HTTP endpoints/); assert.match(html, /Transactions/);
  assert.match(html, /&lt;img/); assert.match(html, /&lt;script&gt;/); assert.doesNotMatch(html, /<img|<script/);
  report.transactionResults[0].name = '\u001b[2J\nunsafe';
  const text = consoleReport(report, { stream: { isTTY: false } });
  assert.match(text, /HTTP endpoints/); assert.match(text, /Transactions/); assert.doesNotMatch(text, /\u001b/);
  const oldReport = { ...report, endpointResults: undefined, transactionResults: undefined };
  assert.doesNotThrow(() => htmlReport(oldReport)); assert.doesNotThrow(() => consoleReport(oldReport));
});
