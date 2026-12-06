import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { normalizeOptions } from '../src/options.js';
import { environmentOptions, mergeOptions } from '../src/config.js';
import { Metrics } from '../src/metrics.js';
import { createBrowserRuntime } from '../src/browser.js';
import { convertPlaywright, recordBrowser } from '../src/record.js';
import { prepareScenarios } from '../src/scenarios.js';
import { run } from '../src/index.js';
import { consoleReport } from '../src/console-report.js';
import { htmlReport } from '../src/report.js';

let parser;
try { parser = await import('acorn'); } catch {}
const recorded = `import { test, expect } from '@playwright/test';
test('test', async ({ page }) => {
  await page.goto('http://example.test');
  await page.getByLabel('Username').fill('private-user');
  await page.getByLabel('Password').fill('private-password');
  await expect(page.locator('#output')).toContainText('success');
});`;

test('browser options validate caps, engine compatibility, and metric definitions', () => {
  const options = normalizeOptions({ engine: 'browser', iterations: 1 });
  assert.equal(options.browser.session, 'iteration');
  assert.equal(options.customMetrics.browser_req_duration, 'trend');
  for (const input of [{ engine: 'invalid' }, { browser: {} }, { engine: 'browser', rate: 1 },
    { engine: 'browser', vus: 21 }, { engine: 'browser', browser: { processes: 5 } },
    { engine: 'browser', browser: { session: 'shared' } }, { engine: 'browser', browser: { headless: 'true' } },
    { engine: 'browser', customMetrics: { browser_reqs: 'trend' } }]) assert.throws(() => normalizeOptions(input));
  assert.throws(() => prepareScenarios({ default() {}, options: { scenarios: { a: { engine: 'browser', iterations: 1 } } } }), /single workload/);
  assert.throws(() => prepareScenarios({ options: { engine: 'browser', scenarios: {} } }), /HTTP-only/);
});

test('browser runtime isolates contexts, reuses only per-VU sessions, and closes on abort', async () => {
  const contexts = [], processes = [];
  const library = { chromium: { launch: async () => {
    const browser = { closed: false, close: async () => { browser.closed = true; }, newContext: async () => {
      const context = new EventEmitter();
      Object.assign(context, { closed: false, close: async () => { context.closed = true; }, setDefaultTimeout() {}, setDefaultNavigationTimeout() {}, newPage: async () => {
        const page = new EventEmitter(); context.emit('page', page); return page;
      } });
      contexts.push(context); return context;
    } };
    processes.push(browser); return browser;
  } } };
  const options = normalizeOptions({ engine: 'browser', vus: 2, iterations: 4, browser: { session: 'vu', processes: 2 } });
  const metrics = new Metrics(options.customMetrics), controller = new AbortController();
  const runtime = await createBrowserRuntime(options, controller.signal, metrics, library);
  const first = await runtime.acquire(1), second = await runtime.acquire(2);
  assert.notEqual(first.context, second.context);
  await runtime.release(1);
  assert.equal((await runtime.acquire(1)).context, first.context);
  await runtime.release(1, true);
  assert.equal(first.context.closed, true);
  assert.notEqual((await runtime.acquire(1)).context, first.context);
  controller.abort(); await runtime.close();
  assert.ok(contexts.every(c => c.closed)); assert.ok(processes.every(p => p.closed));
  await assert.rejects(runtime.acquire(1), /interrupted/);
  const freshOptions = normalizeOptions({ engine: 'browser', iterations: 2 });
  const fresh = await createBrowserRuntime(freshOptions, new AbortController().signal, new Metrics(freshOptions.customMetrics), library);
  const before = await fresh.acquire(1); await fresh.release(1);
  const after = await fresh.acquire(1);
  assert.equal(before.context.closed, true); assert.notEqual(before.context, after.context);
  await fresh.close();
});

test('explicit browser ceilings override the conservative default through script, env and CLI layers', () => {
  const script = { engine: 'browser', vus: 25, browser: { maxVUs: 30, session: 'vu', processes: 2 } };
  assert.equal(normalizeOptions(script).vus, 25);
  const merged = mergeOptions(script, environmentOptions({ LOADSTRIDE_BROWSER_MAX_VUS: '50', LOADSTRIDE_BROWSER_PROCESSES: '3' }), { browser: { maxVUs: 100 } });
  assert.equal(merged.browser.session, 'vu');
  assert.equal(merged.browser.processes, 3);
  assert.equal(normalizeOptions(merged).browser.maxVUs, 100);
  for (const maxVUs of [0, -1, 100001, 1.2, NaN]) assert.throws(() => normalizeOptions({ engine: 'browser', browser: { maxVUs } }), /maxVUs/);
  assert.throws(() => normalizeOptions({ engine: 'browser', vus: 31, browser: { maxVUs: 30 } }), /exceed/);
  assert.throws(() => normalizeOptions(environmentOptions({ LOADSTRIDE_BROWSER_MAX_VUS: '50' })), /browser options/);
});

test('real Chromium can execute above 20 VUs when the ceiling is explicitly increased', { skip: process.env.LOADSTRIDE_BROWSER_TESTS !== '1' && process.env.npm_lifecycle_event !== 'test:browser' }, async t => {
  const server = createServer((req, res) => { res.setHeader('content-type', 'text/html'); res.end('<html><link rel="icon" href="data:,"><h1>Capacity smoke</h1></html>'); });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const report = await run({ options: { engine: 'browser', vus: 25, iterations: 25, timeout: '30s', browser: { maxVUs: 25, processes: 2 } }, default: async ({ page, expect }) => {
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await expect(page.locator('h1')).toHaveText('Capacity smoke');
  } });
  assert.equal(report.passed, true, JSON.stringify(report.errors));
  assert.equal(report.peakVUs, 25); assert.equal(report.metrics.iterations.count, 25);
  assert.equal(report.metrics.browser_reqs.count, 25); assert.equal(report.metrics.browser_req_failed.rate, 0);
});

test('codegen conversion parses one test, parameterizes typed input, and rejects unsupported suites', { skip: !parser }, async () => {
  const result = await convertPlaywright(recorded);
  parser.parse(result.source, { ecmaVersion: 'latest', sourceType: 'module' });
  assert.doesNotMatch(result.source, /private-password|private-user|@playwright\/test/);
  assert.deepEqual(result.variables, ['LOADSTRIDE_INPUT_1', 'LOADSTRIDE_INPUT_2']);
  assert.match(result.source, /engine: 'browser'/);
  assert.match((await convertPlaywright(recorded.replace("test('test'", "test.use({serviceWorkers: 'block'});\ntest('test'"))).source, /engine: 'browser'/);
  for (const bad of [recorded + '\ntest("second", async ({page})=>{});', recorded.replace('({ page })', '({ request })'), recorded.replace("import { test, expect } from '@playwright/test';", 'const secret = 1;')]) await assert.rejects(convertPlaywright(bad));
});

test('record wrapper writes a loadstride script and preserves raw output after failed conversion', { skip: !parser }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'loadstride-record-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const out = join(dir, 'flow.mjs');
  await recordBrowser('http://example.test', out, { launch: async raw => { await writeFile(raw, recorded); return { code: 0 }; } });
  assert.match(await readFile(out, 'utf8'), /LOADSTRIDE_INPUT_1/);
  await assert.rejects(recordBrowser('http://example.test', out), /EEXIST/);
  let rawPath;
  await assert.rejects(recordBrowser('http://example.test', join(dir, 'bad.mjs'), { launch: async raw => {
    rawPath = raw; await writeFile(raw, 'invalid generated file'); return { code: 0 };
  } }), /raw recording retained/);
  assert.equal(await readFile(rawPath, 'utf8'), 'invalid generated file');
  await assert.rejects(readFile(join(dir, 'bad.mjs')), /ENOENT/);
  await rm(join(rawPath, '..'), { recursive: true, force: true });
  const controller = new AbortController();
  await assert.rejects(recordBrowser('http://example.test', join(dir, 'cancelled.mjs'), { signal: controller.signal, launch: async raw => {
    rawPath = raw; await writeFile(raw, recorded); controller.abort(); return { code: 0 };
  } }), /interrupted/);
  await assert.rejects(readFile(join(dir, 'cancelled.mjs')), /ENOENT/);
  await rm(join(rawPath, '..'), { recursive: true, force: true });
});

test('real Chromium runs a converted flow with isolated users, browser metrics, assertions and cancellation', { skip: process.env.LOADSTRIDE_BROWSER_TESTS !== '1' && process.env.npm_lifecycle_event !== 'test:browser' }, async t => {
  const server = createServer(async (req, res) => {
    res.setHeader('content-type', 'text/html');
    if (req.url === '/slow') return; // Closed by test cleanup/cancellation.
    if (req.url.startsWith('/failure')) res.statusCode = 503;
    res.end(`<html><head><link rel="icon" href="data:,"></head><body><label>Username<input id="name"></label><label>Password<input></label><div id="output">success</div></body></html>`);
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const url = `http://127.0.0.1:${server.address().port}`;
  const dir = await mkdtemp(join(tmpdir(), 'loadstride-browser-integration-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const converted = await convertPlaywright(recorded.replace('http://example.test', url));
  const file = join(dir, 'flow.mjs'); await writeFile(file, converted.source);
  const flow = await import(pathToFileURL(file));
  const old = [process.env.LOADSTRIDE_INPUT_1, process.env.LOADSTRIDE_INPUT_2];
  process.env.LOADSTRIDE_INPUT_1 = 'test-user'; process.env.LOADSTRIDE_INPUT_2 = 'test-password';
  t.after(() => { for (const [i, name] of ['LOADSTRIDE_INPUT_1', 'LOADSTRIDE_INPUT_2'].entries()) { if (old[i] === undefined) delete process.env[name]; else process.env[name] = old[i]; } });
  const report = await run({ ...flow, default: context => context.transaction('recorded flow', () => flow.default(context)) }, {
    vus: 2, iterations: 4, timeout: 10000, scopedThresholds: [
      { scope: 'endpoint', source: 'browser', method: 'GET', name: url + '/', thresholds: { samples: ['count==4'], failures: ['rate==0'] } },
      { scope: 'transaction', name: 'recorded flow', thresholds: { samples: ['count==4'], failures: ['count==0'] } },
    ],
  });
  assert.equal(report.passed, true, JSON.stringify(report.errors));
  assert.equal(report.metrics.iterations.count, 4);
  assert.equal(report.metrics.browser_reqs.count, 4);
  assert.equal(report.metrics.http_reqs.count, 0);
  assert.equal(report.endpointResults.reduce((sum, row) => sum + row.count, 0), report.metrics.browser_reqs.count);
  assert.ok(report.endpointResults.every(row => row.source === 'browser'));
  assert.equal(report.transactionResults[0].count, 4);
  assert.equal(report.transactionResults[0].failed, 0);
  assert.ok(report.thresholds.every(value => value.passed));
  assert.ok(report.thresholds.some(value => value.scope?.source === 'browser'));
  assert.ok(report.metrics.browser_dom_content_loaded.count > 0);
  assert.match(consoleReport(report), /Browser network and page metrics/);
  assert.match(htmlReport(report), /Browser requests/);
  const identities = new Map();
  const reuse = await run({ options: { engine: 'browser', vus: 2, iterations: 4, browser: { session: 'vu' } }, default: async ({ page, context, vu }) => {
    if (identities.has(vu)) assert.equal(identities.get(vu), context);
    identities.set(vu, context);
    await page.goto(url);
    await page.evaluate(id => { if (localStorage.vu && localStorage.vu !== String(id)) throw Error('Leaked storage'); localStorage.vu = id; }, vu);
  } });
  assert.equal(reuse.passed, true); assert.notEqual(identities.get(1), identities.get(2));
  const failed = await run({ options: { engine: 'browser', iterations: 1, timeout: 1000 }, default: async ({ page, expect, transaction }) => transaction('assertion', async () => { await page.goto(url); await expect(page.locator('#output')).toHaveText('wrong'); }) });
  assert.equal(failed.passed, false); assert.equal(failed.metrics.iteration_errors.count, 1);
  assert.equal(failed.transactionResults[0].failed, 1);
  const networkFailure = await run({ options: { engine: 'browser', iterations: 1,
    scopedThresholds: [{ scope: 'endpoint', source: 'browser', method: 'GET', name: url + '/failure', thresholds: { failures: ['count==0'] } }],
  }, default: ({ page, transaction }) => transaction('unasserted response', () => page.goto(url + '/failure?token=hidden')) });
  assert.equal(networkFailure.endpointResults[0].failed, 1);
  assert.equal(networkFailure.endpointResults[0].statuses['503'], 1);
  assert.equal(networkFailure.endpointResults[0].dataReceivedBytes, networkFailure.metrics.browser_data_received.count);
  assert.equal(networkFailure.transactionResults[0].failed, 0);
  assert.equal(networkFailure.passed, false);
  assert.equal(networkFailure.thresholds[0].actual, 1);
  assert.doesNotMatch(JSON.stringify(networkFailure.endpointResults), /token=hidden/);
  const controller = new AbortController();
  let timer;
  try {
    const cancelled = await run({ options: { engine: 'browser', duration: 10000, timeout: 10000 }, default: async ({ page, transaction }) => transaction('cancelled navigation', async () => {
      timer = setTimeout(() => controller.abort(), 50);
      await page.goto(url + '/slow');
    }) }, {}, { signal: controller.signal });
    assert.equal(cancelled.interrupted, true); assert.equal(cancelled.passed, false);
    assert.equal(cancelled.transactionResults[0].failed, 1);
    assert.equal(cancelled.endpointResults[0].failed, 1);
  } finally { clearTimeout(timer); }
});
