import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../src/index.js';
import { normalizeOptions } from '../src/options.js';
import { Metrics, compileThresholds, evaluateThresholds } from '../src/metrics.js';

async function target(t) {
  let active = 0, peak = 0;
  const server = createServer((req, res) => {
    active++;
    peak = Math.max(peak, active);
    res.once('close', () => active--);
    if (req.url === '/slow') {
      const timer = setTimeout(() => res.end('slow'), 200);
      res.once('close', () => clearTimeout(timer));
    } else if (req.url === '/failure') { res.writeHead(500); res.end('failure'); }
    else if (req.url === '/large') res.end('x'.repeat(10000));
    else if (req.method === 'POST') {
      let body = '';
      req.on('data', chunk => body += chunk);
      req.on('end', () => res.end(body));
    } else {
      setTimeout(() => { res.setHeader('content-type', 'application/json'); res.end('{"ok":true}'); }, 5);
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  return { url: `http://127.0.0.1:${server.address().port}`, peak: () => peak };
}

test('validates durations, counts, and threshold grammar before execution', async () => {
  assert.equal(normalizeOptions({ duration: '0.5s' }).duration, 500);
  for (const options of [{ vus: 0 }, { iterations: -1 }, { duration: '0s' }, { duration: '1s', iterations: 1 }, { timeout: 'no' }]) {
    assert.throws(() => normalizeOptions(options));
  }
  let called = false;
  await assert.rejects(run({ options: { thresholds: { fake: ['rate<1'] } }, default() { called = true; } }), /Invalid threshold/);
  assert.equal(called, false);
});

test('histogram percentiles, rates, and zero-observation thresholds', () => {
  const m = new Metrics();
  for (let i = 1; i <= 100; i++) m.request(i, 200, 10);
  const summary = m.summary(2);
  assert.equal(summary.http_reqs.rate, 50);
  assert.ok(Math.abs(summary.http_req_duration['p(99)'] - 99) < 0.1);
  assert.equal(summary.data_received.bytes, 1000);
  const rules = compileThresholds({ http_req_duration: ['p(99)<100'], http_req_failed: ['rate==0'] });
  assert.ok(evaluateThresholds(rules, summary).every(t => t.passed));
  assert.equal(evaluateThresholds(rules, new Metrics().summary(1))[0].passed, false);
});

test('executes total iterations concurrently with setup data and checks', async t => {
  const server = await target(t);
  const indices = new Set();
  let teardownData;
  const report = await run({
    options: { vus: 3, iterations: 12, thresholds: { checks: ['rate==1'], http_req_failed: ['rate==0'] } },
    setup: async ({ http }) => { await http.get(server.url); return { token: 'test' }; },
    teardown: async (data, { http }) => { await http.get(server.url); teardownData = data; },
    default: async ({ http, check, iteration, data, vu }) => {
      assert.equal(data.token, 'test');
      assert.ok(vu >= 1 && vu <= 3);
      indices.add(iteration);
      check(await http.get(server.url), { ok: r => r.json().ok });
    },
  });
  assert.equal(report.passed, true);
  assert.equal(report.metrics.iterations.count, 12);
  assert.equal(report.metrics.http_reqs.count, 12);
  assert.equal(indices.size, 12);
  assert.ok(server.peak() > 1);
  assert.deepEqual(teardownData, { token: 'test' });
});

test('records HTTP failures, request timeouts, body caps, and POST bodies', async t => {
  const server = await target(t);
  const responses = [];
  const report = await run({ options: { iterations: 1, thresholds: { http_req_failed: ['rate==0'] } },
    default: async ({ http }) => {
      responses.push(await http.get(server.url + '/failure'));
      responses.push(await http.get(server.url + '/slow', { timeout: 15 }));
      responses.push(await http.get(server.url + '/large', { maxBodyBytes: 20 }));
      responses.push(await http.post(server.url, '{"posted":true}'));
    },
  });
  assert.equal(report.passed, false);
  assert.equal(report.metrics.http_req_failed.count, 2);
  assert.equal(responses[0].status, 500);
  assert.ok(responses[1].error);
  assert.equal(responses[2].bytes, 10000);
  assert.equal(responses[2].body.length, 20);
  assert.equal(responses[2].bodyTruncated, true);
  assert.throws(() => responses[2].json(), /truncated/);
  assert.deepEqual(responses[3].json(), { posted: true });
});

test('HTTP transport failures retain diagnostic codes without fabricating a response status', async () => {
  const server = createServer();
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}`;
  await new Promise(resolve => server.close(resolve));
  let response;
  const report = await run({ options: { iterations: 1 }, default: async ({ http }) => { response = await http.get(url); } });
  assert.equal(response.status, 0);
  assert.equal(response.errorCode, 'ECONNREFUSED');
  assert.ok(report.errors.some(error => error.includes('[ECONNREFUSED]')));
});

test('iteration exceptions fail a run and check exceptions count as failures', async () => {
  const report = await run({ options: { iterations: 2, thresholds: { checks: ['rate==1'] } },
    default: ({ check }) => { check(null, { broken: () => { throw Error('check'); } }); throw Error('iteration'); },
  });
  assert.equal(report.passed, false);
  assert.equal(report.metrics.iteration_errors.count, 2);
  assert.equal(report.metrics.checks.failed, 2);
});

test('duration run stops scheduling and aborts requests after graceful period', async t => {
  const server = await target(t);
  const report = await run({ options: { duration: '20ms', gracefulStop: '20ms' },
    default: async ({ http }) => { await http.get(server.url + '/slow'); },
  });
  assert.equal(report.interrupted, true);
  assert.equal(report.metrics.http_req_failed.count, 1);
  assert.ok(report.duration < 1);
});

test('external cancellation interrupts async sleep', async () => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20);
  try {
    const report = await run({ options: { iterations: 100 }, default: async ({ sleep }) => sleep(10) }, {}, { signal: controller.signal });
    assert.equal(report.interrupted, true);
    assert.equal(report.passed, false);
  } finally { clearTimeout(timer); }
});

test('synchronous iterations yield so duration timers can run', async () => {
  const report = await run({ options: { duration: '20ms' }, default: () => {} });
  assert.ok(report.metrics.iterations.count > 0);
  assert.ok(report.duration < 1);
  assert.equal(report.interrupted, false);
});

test('CLI exports reports, overrides script mode, and returns threshold exit code', async t => {
  const server = await target(t);
  const dir = await mkdtemp(join(tmpdir(), 'loadstride-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const script = join(dir, 'test.mjs');
  const output = join(dir, 'report.json');
  await writeFile(script, `export const options = { duration: '1s', thresholds: { http_req_failed: ['rate==0'] } };\nexport default async ({http}) => { await http.get(${JSON.stringify(server.url + '/failure')}); };`);
  const child = spawn(process.execPath, ['bin/loadstride.js', 'run', script, '--iterations', '2', '--json', output, '--html', join(dir, 'report.html')]);
  let stdout = '', stderr = '';
  child.stdout.on('data', chunk => stdout += chunk);
  child.stderr.on('data', chunk => stderr += chunk);
  const [code] = await once(child, 'close');
  assert.equal(code, 1, stderr);
  assert.match(stdout, /FAIL/);
  const report = JSON.parse(await readFile(output, 'utf8'));
  assert.equal(report.metrics.http_reqs.count, 2);
  assert.equal(report.options.iterations, 2);
  const html = await readFile(join(dir, 'report.html'), 'utf8');
  assert.match(html, />FAIL<\/span>/);
  assert.match(html, /<svg/);
  assert.match(html, /<td>500<\/td>/);
  assert.match(html, /rate==0/);
});

test('arrival rate reports capacity drops against a slow HTTP target and fails threshold', async t => {
  const server = await target(t);
  const report = await run({ options: { rate: 100, maxVUs: 2, duration: '300ms',
    thresholds: { dropped_iterations: ['count==0'] } },
    default: async ({ http }) => { await http.get(server.url + '/slow'); },
  });
  assert.equal(report.passed, false);
  assert.equal(report.interrupted, false);
  assert.ok(server.peak() <= 2);
  assert.ok(report.scheduler.droppedByReason.capacity > 0);
  assert.equal(report.metrics.iterations_started.count + report.metrics.dropped_iterations.count, 30);
  assert.equal(report.scheduler.consideredIterations, 30);
  assert.equal(report.metrics.iterations_started.count, report.metrics.http_reqs.count);
  assert.equal(report.metrics.iterations_started.count, report.metrics.iterations.count);
  assert.equal(report.metrics.scheduling_delay.count, report.metrics.iterations_started.count);
});

test('arrival scheduler cancellation interrupts its wait and in-flight sleeps', async () => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30);
  try {
    const report = await run({ options: { rate: 1, maxVUs: 1, duration: '10s' },
      default: async ({ sleep }) => sleep(10),
    }, {}, { signal: controller.signal });
    assert.equal(report.interrupted, true);
    assert.equal(report.passed, false);
    assert.equal(report.metrics.iterations_started.count, 1);
    assert.equal(report.metrics.dropped_iterations.count, 0);
    assert.ok(report.duration < 1);
  } finally { clearTimeout(timer); }
});

test('arrival run aborts work at graceful deadline', async () => {
  const report = await run({ options: { rate: 10, maxVUs: 1, duration: '50ms', gracefulStop: '20ms' },
    default: async ({ sleep }) => sleep(10),
  });
  assert.equal(report.interrupted, true);
  assert.equal(report.passed, false);
  assert.ok(report.duration < 1);
});

test('CLI selects arrival executor, emits scheduler JSON, and rejects rate with iterations', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'loadstride-arrival-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const script = join(dir, 'test.mjs');
  const output = join(dir, 'report.json');
  await writeFile(script, `export const options = { executor: 'constant-vus', iterations: 1 };\nexport default async () => {};`);
  async function cli(args) {
    const child = spawn(process.execPath, ['bin/loadstride.js', 'run', script, ...args]);
    let stdout = '', stderr = '';
    child.stdout.on('data', chunk => stdout += chunk);
    child.stderr.on('data', chunk => stderr += chunk);
    const [code] = await once(child, 'close');
    return { code, stdout, stderr };
  }
  const result = await cli(['--rate', '10', '--max-vus', '3', '--scheduling', 'precision', '--duration', '300ms', '--json', output]);
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /Arrival rate: 10/);
  const report = JSON.parse(await readFile(output, 'utf8'));
  assert.equal(report.options.executor, 'constant-arrival-rate');
  assert.equal(report.options.maxVUs, 3);
  assert.equal(report.options.scheduling, 'precision');
  assert.match(result.stdout, /precision/);
  assert.equal(report.scheduler.plannedIterations, 3);
  assert.equal(report.metrics.iterations_started.count + report.metrics.dropped_iterations.count, 3);
  assert.equal((await cli(['--rate', '10', '--iterations', '5'])).code, 2);
  // A fixed-iteration CLI run must also replace arrival options from a script.
  await writeFile(script, `export const options = { rate: 10, maxVUs: 3, duration: '1s' };\nexport default async () => {};`);
  assert.equal((await cli(['--iterations', '2'])).code, 0);
});

test('both ramping modes execute HTTP load and preserve accounting through drain', async t => {
  const server = await target(t);
  for (const executor of ['ramping-vus', 'ramping-arrival-rate']) {
    const arrival = executor === 'ramping-arrival-rate';
    const report = await run({ options: { executor,
      ...(arrival ? { startRate: 10, maxVUs: 3 } : { startVUs: 1 }),
      stages: [{ duration: '100ms', target: arrival ? 20 : 3 },
        { duration: '150ms', target: arrival ? 20 : 3 }, { duration: '100ms', target: 0 }],
      thresholds: { http_req_failed: ['rate==0'], checks: ['rate==1'] } },
      default: async ({ http, check }) => check(await http.get(server.url), { ok: r => r.status === 200 && !r.error }),
    });
    assert.equal(report.passed, true);
    assert.ok(report.metrics.http_reqs.count > 0);
    assert.equal(report.metrics.http_reqs.count, report.metrics.iterations_started.count);
    if (arrival) {
      assert.equal(report.scheduler.plannedIterations, 6);
      assert.equal(report.metrics.iterations_started.count + report.metrics.dropped_iterations.count, 6);
      assert.ok(report.scheduler.peakVUs <= 3);
    }
  }
});
