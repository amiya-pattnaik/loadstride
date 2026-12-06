import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { run } from '../src/index.js';
import { Metrics, compileThresholds, evaluateThresholds } from '../src/metrics.js';
import { CustomMetrics } from '../src/custom-metrics.js';
import { consoleReport } from '../src/console-report.js';
import { htmlReport } from '../src/report.js';
import { prepareScenarios } from '../src/scenarios.js';

test('named arrival scenarios select scheduling independently and reject a global policy', async () => {
  const module = { default: async () => {}, options: { scenarios: {
    precise: { rate: 1000, maxVUs: 2, duration: 30, scheduling: 'precision' },
    standard: { rate: 100, maxVUs: 2, duration: 30 },
  } } };
  assert.throws(() => prepareScenarios(module, { scheduling: 'precision' }), /global workload/);
  const report = await run(module);
  assert.equal(report.passed, true);
  assert.deepEqual(report.scenarios.map(s => s.options.scheduling), ['precision', 'timer']);
  for (const scenario of report.scenarios) {
    assert.equal(scenario.metrics.iterations_started.count + scenario.metrics.dropped_iterations.count, scenario.scheduler.plannedIterations);
  }
  assert.match(htmlReport(report), /Scheduling/);
});

test('custom counters, boolean rates, and timing trends validate input and evaluate thresholds', () => {
  const m = new Metrics({ orders: 'counter', success: 'rate', timing: 'trend' });
  m.custom.api.orders.add(2); m.custom.api.orders.add(1);
  m.custom.api.success.add(true); m.custom.api.success.add(false);
  for (const ms of [10, 20, 30]) m.custom.api.timing.add(ms);
  const values = m.summary(2);
  assert.equal(values.orders.count, 3); assert.equal(values.orders.rate, 1.5);
  assert.equal(values.success.rate, .5); assert.equal(values.success.failed, 1);
  assert.ok(Math.abs(values.timing.avg - 20) < .05);
  const rules = compileThresholds({ orders: ['count==3'], success: ['rate>=0.5'], timing: ['p(99)<31'] }, m.custom.definitions);
  assert.ok(evaluateThresholds(rules, values).every(t => t.passed));
  assert.throws(() => m.custom.api.orders.add(-1));
  assert.throws(() => m.custom.api.orders.add(.5));
  assert.throws(() => m.custom.api.success.add('true'));
  assert.throws(() => m.custom.api.timing.add(Infinity));
  assert.throws(() => new CustomMetrics({ http_reqs: 'counter' }), /reserved/);
  assert.throws(() => new CustomMetrics({ invalid: 'unknown' }), /type/);
  const empty = new Metrics({ success: 'rate', timing: 'trend' });
  const emptyRules = compileThresholds({ success: ['rate==0'], timing: ['p(99)<1'] }, empty.custom.definitions);
  assert.ok(evaluateThresholds(emptyRules, empty.summary(1)).every(t => !t.passed));
});

test('histogram merging uses combined samples rather than averaging scenario percentiles', () => {
  const a = new Metrics({ timing: 'trend' }), b = new Metrics({ timing: 'trend' });
  for (let i = 0; i < 100; i++) { a.request(1, 200, 1); a.custom.api.timing.add(1); }
  b.request(100, 500, 1); b.custom.api.timing.add(100);
  a.merge(b);
  const values = a.summary(1);
  assert.equal(values.http_reqs.count, 101);
  assert.equal(values.http_req_failed.count, 1);
  assert.ok(values.http_req_duration['p(99)'] < 2);
  assert.ok(values.timing['p(99)'] < 2);
  assert.equal(values.data_received.bytes, 101);
});

test('scenarios overlap, setup/teardown run once, context is scoped, and thresholds remain independent', async () => {
  let setups = 0, teardowns = 0, active = 0, peak = 0;
  const calls = { browse: 0, checkout: 0 };
  const module = {
    options: { customMetrics: { successes: 'rate' }, thresholds: { successes: ['rate>=0.5'] },
      scenarios: { browse: { exec: 'workflow', vus: 2, iterations: 4 },
        checkout: { exec: 'workflow', vus: 2, iterations: 4, thresholds: { successes: ['rate==1'] } } } },
    setup: () => { setups++; return { token: 'shared' }; },
    teardown: data => { teardowns++; assert.equal(data.token, 'shared'); },
    workflow: async ({ scenario, data, metrics, check, sleep }) => {
      assert.equal(data.token, 'shared'); calls[scenario]++;
      active++; peak = Math.max(peak, active);
      const ok = scenario === 'browse';
      metrics.successes.add(ok); check(ok, { 'business succeeded': value => value });
      await sleep(.01); active--;
    },
  };
  const report = await run(module);
  assert.equal(setups, 1); assert.equal(teardowns, 1);
  assert.equal(peak, 4); assert.equal(report.peakVUs, 4);
  assert.deepEqual(calls, { browse: 4, checkout: 4 });
  assert.equal(report.metrics.iterations.count, 8);
  assert.equal(report.metrics.successes.rate, .5);
  assert.equal(report.thresholds[0].passed, true);
  assert.equal(report.scenarios[0].passed, true);
  assert.equal(report.scenarios[1].passed, false);
  assert.equal(report.passed, false);
  assert.match(consoleReport(report), /Scenario: checkout/);
  const html = htmlReport(report);
  assert.match(html, /Scenario results/); assert.match(html, /<details/);
  assert.match(html, /checkout · FAIL/); assert.match(html, /Custom metrics/);
});

test('scenario validation happens before setup or traffic', async () => {
  let called = false;
  const module = { setup: () => { called = true; }, workflow() {} };
  for (const options of [
    { scenarios: {} }, { scenarios: [] }, { scenarios: { broken: { exec: 'missing', iterations: 1 } } },
    { scenarios: { broken: { exec: 'constructor', iterations: 1 } } },
    { rate: 50, scenarios: { test: { exec: 'workflow' } } },
    { scenarios: { test: { exec: 'workflow', startTime: '-1s' } } },
    { scenarios: { test: { exec: 'workflow', thresholds: { unknown: ['count==1'] } } } },
    { scenarios: { one: { exec: 'workflow', customMetrics: { metric: 'counter' } }, two: { exec: 'workflow', customMetrics: { metric: 'rate' } } } },
  ]) await assert.rejects(run({ ...module, options }));
  assert.equal(called, false);
});

test('start delays are respected and cancellation prevents delayed work from starting', async () => {
  let started;
  const baseline = performance.now();
  const report = await run({ options: { scenarios: { late: { exec: 'workflow', iterations: 1, startTime: '50ms' } } },
    workflow: () => { started = performance.now(); } });
  assert.ok(started - baseline >= 40);
  assert.equal(report.scenarios[0].startTime, .05);
  assert.equal(report.scenarios[0].metrics.iterations.count, 1);
  const controller = new AbortController();
  const snapshots = [];
  let delayedCalls = 0;
  const timer = setTimeout(() => controller.abort(), 120);
  try {
    const interrupted = await run({ options: { scenarios: {
      active: { exec: 'active', iterations: 10 }, delayed: { exec: 'delayed', iterations: 1, startTime: '5s' } } },
      active: async ({ sleep }) => sleep(10), delayed: () => { delayedCalls++; },
    }, {}, { signal: controller.signal, onProgress: snapshot => snapshots.push(snapshot), progressInterval: 100 });
    assert.equal(interrupted.interrupted, true);
    assert.equal(delayedCalls, 0);
    assert.equal(interrupted.scenarios[1].metrics.iterations_started.count, 0);
    assert.equal(snapshots.at(-1).phase, 'interrupted');
    assert.ok(snapshots.some(s => s.activeVUs === 1 && s.scenarios[1].phase === 'waiting'));
  } finally { clearTimeout(timer); }
});

test('scenario grace cancellation stays local and a failed root observer stops cooperative work', async () => {
  const report = await run({ options: { scenarios: {
    slow: { exec: 'slow', duration: '20ms', gracefulStop: '20ms' },
    healthy: { exec: 'healthy', iterations: 4 },
  } }, slow: async ({ sleep }) => sleep(10), healthy: async ({ sleep }) => sleep(.02) });
  assert.equal(report.scenarios[0].interrupted, true);
  assert.equal(report.scenarios[1].metrics.iterations.count, 4);
  assert.equal(report.scenarios[1].passed, true);
  assert.equal(report.passed, false);
  await assert.rejects(run({ options: { scenarios: { test: { exec: 'workflow', iterations: 2 } } },
    workflow: async ({ sleep }) => sleep(10) }, {}, { progressInterval: 100, onProgress: snapshot => {
      if (snapshot.activeVUs) throw Error('observer failure');
    } }), /observer failure/);
});

test('single-scenario custom metrics remain supported and HTML escapes metric-related content', async () => {
  const report = await run({ options: { iterations: 1, customMetrics: { business_success: 'rate' },
    thresholds: { business_success: ['rate==1'] } },
    default: ({ metrics }) => metrics.business_success.add(false) });
  assert.equal(report.passed, false);
  assert.equal(report.metrics.business_success.failed, 1);
  assert.match(consoleReport(report), /business_success/);
  assert.match(htmlReport(report), /business_success/);
});

test('real HTTP 200 business failures fail checkout thresholds; CLI writes all scenario reports', async t => {
  const server = createServer((req, res) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ ok: req.url !== '/checkout' })); });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const dir = await mkdtemp(join(tmpdir(), 'loadstride-scenarios-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const url = `http://127.0.0.1:${server.address().port}`;
  await writeFile(join(dir, '.env'), `TARGET_URL=${url}\n`);
  await writeFile(join(dir, 'test.mjs'), `
export const options = { customMetrics: { success: 'rate' }, scenarios: {
  browse: { exec: 'workflow', iterations: 3 }, checkout: { exec: 'workflow', iterations: 2, thresholds: { success: ['rate==1'] } }
}};
export async function workflow({http, scenario, metrics}) { const response = await http.get(process.env.TARGET_URL + '/' + scenario); metrics.success.add(response.json().ok); }
`);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('LOADSTRIDE_') && key !== 'TARGET_URL'));
  const child = spawn(process.execPath, [fileURLToPath(new URL('../bin/loadstride.js', import.meta.url)), 'run', 'test.mjs', '--json', 'report.json', '--html', 'report.html', '--progress', 'plain'], { cwd: dir, env });
  let stdout = '', stderr = '';
  child.stdout.on('data', chunk => stdout += chunk); child.stderr.on('data', chunk => stderr += chunk);
  const [code] = await once(child, 'close');
  assert.equal(code, 1, stderr);
  assert.match(stdout, /Scenario: checkout/); assert.match(stderr, /scenarios active/);
  const report = JSON.parse(await readFile(join(dir, 'report.json'), 'utf8'));
  assert.equal(report.metrics.http_reqs.count, 5);
  assert.equal(report.metrics.http_req_failed.count, 0);
  assert.equal(report.scenarios[1].passed, false);
  assert.equal(report.scenarios[0].passed, true);
  assert.match(await readFile(join(dir, 'report.html'), 'utf8'), /checkout · FAIL/);
});


test('cancellation during teardown marks single and multi-scenario reports interrupted', async () => {
  for (const multiple of [false, true]) {
    const controller = new AbortController();
    const module = multiple ? { options: { scenarios: { one: { exec: 'workflow', iterations: 1 } } }, workflow() {} }
      : { options: { iterations: 1 }, default() {} };
    module.teardown = () => controller.abort();
    const report = await run(module, {}, { signal: controller.signal });
    assert.equal(report.interrupted, true);
    assert.equal(report.passed, false);
  }
});

test('duration-based scenario progress follows the overall scheduled window', async () => {
  const snapshots = [];
  await run({ options: { scenarios: {
    first: { exec: 'workflow', duration: '150ms' },
    second: { exec: 'workflow', duration: '150ms', startTime: '50ms' },
  } }, workflow: async ({ sleep }) => sleep(.01) }, {}, {
    progressInterval: 100, onProgress: snapshot => snapshots.push(snapshot),
  });
  const update = snapshots.find(s => s.phase === 'running' && s.elapsed >= .09);
  assert.ok(update);
  assert.equal(update.duration, .2);
  assert.ok(Math.abs(update.progress - update.elapsed / update.duration) < 1e-9);
});
