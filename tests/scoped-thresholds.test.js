import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, writeFile, readFile, rm, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { run } from '../src/index.js';
import { Breakdowns } from '../src/breakdowns.js';
import { compileScopedThresholds, evaluateScopedThresholds } from '../src/scoped-thresholds.js';
import { prepareScenarios } from '../src/scenarios.js';

const transactionRule = (name, thresholds = { failures: ['count==0'] }) => ({ scope: 'transaction', name, thresholds });
const endpointRule = (name, thresholds, extra = {}) => ({ scope: 'endpoint', source: 'http', method: 'GET', name, thresholds, ...extra });

test('structured scopes match exact source/method/names and use failure counts, fractions and elapsed rates', () => {
  const data = new Breakdowns();
  const name = 'route,with:"punctuation"';
  data.request('http', { method: 'POST', name }, 10, 200, 2, false);
  data.request('http', { method: 'POST', name }, 30, 503, 3, true);
  data.request('http', { method: 'GET', name }, 500, 200, 2, false);
  data.request('browser', { method: 'POST', name }, 900, 200, 2, false);
  const rules = compileScopedThresholds([endpointRule(name, {
    duration: ['p(95)<31'], failures: ['count==1', 'rate==0.5'], samples: ['count==2', 'rate==1'],
  }, { method: 'post' })]);
  const result = evaluateScopedThresholds(rules, data.summary(2));
  assert.ok(result.every(value => value.passed));
  assert.equal(result[0].scope.method, 'POST');
  assert.deepEqual(result.slice(1).map(value => value.actual), [1, 0.5, 2, 1]);
});

test('missing samples, overflow-only names and unobserved checks fail explicitly rather than implying success', async () => {
  const data = new Breakdowns();
  for (let i = 0; i < 101; i++) data.request('http', { method: 'GET', name: `/path/${i}` }, 1, 200, 0, false);
  await data.transaction('no checks', () => {});
  const rules = compileScopedThresholds([
    endpointRule('/path/100', { duration: ['p(95)<500'], failures: ['rate==0'], samples: ['count==0'] }),
    endpointRule('missing', { failures: ['count==0'] }),
    transactionRule('no checks', { checks: ['failed==0', 'rate==0'] }),
  ]);
  const result = evaluateScopedThresholds(rules, data.summary(1));
  assert.ok(result.every(value => !value.passed && !value.observed && value.actual === null));
  assert.equal(result[0].reason, 'No matching samples');
  assert.equal(result.at(-1).reason, 'No checks observed');
});

test('scoped transaction failures change run outcome even when errors are caught or checks do not throw', async () => {
  const report = await run({ options: { iterations: 2, scopedThresholds: [transactionRule('checkout', {
    failures: ['rate==0', 'count==0'], samples: ['count==2'], checks: ['rate==1'],
  })] }, default: async ({ transaction, check, iteration }) => {
    try {
      await transaction('checkout', () => {
        check(iteration === 0, { good: Boolean });
        if (iteration === 0) throw new Error('caught');
      });
    } catch {}
  } });
  assert.equal(report.metrics.iterations.count, 2);
  assert.equal(report.metrics.iteration_errors.count, 0);
  assert.equal(report.passed, false);
  assert.deepEqual(report.thresholds.map(value => value.passed), [false, false, true, false]);
  assert.equal(report.thresholds[0].actual, 1);
  assert.equal(report.thresholds[1].actual, 2);
});

test('invalid scope configuration is rejected before setup or workload execution, including scenario unions', async () => {
  const valid = transactionRule('step');
  const invalid = [null, {}, [null], [{ ...valid, typo: true }], [{ ...valid, scope: 'wildcard' }],
    [{ ...valid, name: '\nunsafe' }], [{ ...valid, source: 'http' }], [{ ...valid, thresholds: {} }],
    [{ ...valid, thresholds: { made_up: ['count==1'] } }], [{ ...valid, thresholds: { duration: ['p(90)<1'] } }],
    [{ ...valid, thresholds: { failures: ['passed==0'] } }], [{ ...valid, thresholds: { failures: [42] } }],
    [{ ...valid, name: '' }],
    [endpointRule('route', { checks: ['rate==1'] })], [endpointRule('route', { samples: ['count==1'] }, { source: 'any' })],
    [endpointRule('route', { samples: ['count==1'] }, { method: 'GET\n' })],
    Array.from({ length: 101 }, () => valid),
    [{ ...valid, thresholds: { samples: Array(21).fill('count>=0') } }],
    [{ ...valid, thresholds: { samples: ['count<' + '9'.repeat(310)] } }],
    Array.from({ length: 51 }, (_, i) => transactionRule(`step${i}`, { samples: Array(20).fill('count>=0') })),
  ];
  for (const scopedThresholds of invalid) {
    let called = false;
    await assert.rejects(run({ options: { iterations: 1, scopedThresholds }, setup() { called = true; }, default() { called = true; } }));
    assert.equal(called, false);
    assert.throws(() => prepareScenarios({ options: { scenarios: { a: { iterations: 1, scopedThresholds } } }, default() {} }));
  }
  const global = Array.from({ length: 100 }, (_, i) => transactionRule(`global-${i}`));
  assert.throws(() => prepareScenarios({ options: { scopedThresholds: global,
    scenarios: { a: { iterations: 1, scopedThresholds: [transactionRule('local')] } } }, default() {} }), /label limit/);
});

test('global selectors reserve labels in every scenario before overflow and merge complete histograms', async t => {
  const server = createServer((req, res) => res.end('ok'));
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const url = `http://127.0.0.1:${server.address().port}`;
  const report = await run({ options: { scopedThresholds: [
    endpointRule('tracked', { samples: ['count==2'], failures: ['rate==0'] }),
    transactionRule('tracked', { samples: ['count==2'], failures: ['count==0'] }),
  ], scenarios: {
    first: { exec: 'flow', iterations: 1, scopedThresholds: [transactionRule('local', { samples: ['count==1'] })] },
    second: { exec: 'flow', iterations: 1 },
  } }, flow: async ({ http, transaction, scenario }) => {
    for (let i = 0; i < 110; i++) {
      await http.get(`${url}/${scenario}/${i}`);
      await transaction(`${scenario}-${i}`, () => {});
    }
    await http.get(url + '/tracked', { name: 'tracked' });
    await transaction('tracked', () => {});
    await transaction('local', () => {});
  } });
  assert.equal(report.passed, true);
  assert.ok(report.thresholds.every(value => value.passed));
  assert.equal(report.endpointResults.find(value => value.name === 'tracked').count, 2);
  assert.equal(report.transactionResults.find(value => value.name === 'tracked').count, 2);
  assert.equal(report.endpointResults.reduce((sum, value) => sum + value.count, 0), 222);
  assert.equal(report.transactionResults.reduce((sum, value) => sum + value.count, 0), 224);
  assert.equal(report.endpointResults.find(value => value.name === 'tracked').duration.count, 2);
  assert.equal(report.scenarios[0].thresholds[0].actual, 1);
  assert.equal(report.scenarios[1].thresholds.length, 0);
});

test('cancelled waiting scenarios report unobserved scoped thresholds and cannot pass the merged run', async () => {
  const controller = new AbortController();
  const report = await run({ options: { scopedThresholds: [transactionRule('waiting')], scenarios: {
    active: { exec: 'active', iterations: 1 },
    waiting: { exec: 'waiting', iterations: 1, startTime: '1s', scopedThresholds: [transactionRule('waiting')] },
  } }, active() { controller.abort(); }, waiting() { throw new Error('must not run'); } }, {}, { signal: controller.signal });
  assert.equal(report.passed, false); assert.equal(report.interrupted, true);
  assert.equal(report.thresholds[0].reason, 'No matching samples');
  assert.equal(report.scenarios[1].thresholds[0].reason, 'No matching samples');
});

test('scenario-local scoped failure fails the whole run while other scenarios and merged rules finish normally', async () => {
  const report = await run({ options: {
    scopedThresholds: [transactionRule('step', { samples: ['count==2'] })],
    scenarios: {
      first: { iterations: 1, scopedThresholds: [transactionRule('step', { samples: ['count==2'] })] },
      second: { iterations: 1 },
    },
  }, default: ({ transaction }) => transaction('step', () => {}) });
  assert.equal(report.thresholds[0].passed, true);
  assert.equal(report.scenarios[0].passed, false);
  assert.equal(report.scenarios[1].passed, true);
  assert.equal(report.metrics.iterations.count, 2);
  assert.equal(report.passed, false);
});

test('CLI returns exit 1 with escaped scoped results in JSON/HTML and exit 2 for preflight errors', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'loadstride-scopes-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('LOADSTRIDE_') && key !== 'TARGET_URL'));
  const cli = async args => {
    const child = spawn(process.execPath, [fileURLToPath(new URL('../bin/loadstride.js', import.meta.url)), ...args], { cwd: dir, env });
    let output = ''; child.stdout.on('data', c => output += c); child.stderr.on('data', c => output += c);
    const [code] = await once(child, 'close'); return { code, output };
  };
  const name = '<img src=x onerror=bad>';
  await writeFile(join(dir, 'flow.mjs'), `export const options=${JSON.stringify({ iterations: 1, scopedThresholds: [transactionRule(name, { samples: ['count==2'] }), transactionRule('missing')] })};export default ({transaction})=>transaction(${JSON.stringify(name)},()=>{});`);
  const result = await cli(['run', 'flow.mjs', '--no-env', '--json', 'report.json', '--html', 'report.html']);
  assert.equal(result.code, 1, result.output);
  assert.match(result.output, /transaction.*samples/); assert.match(result.output, /No matching samples/);
  const report = JSON.parse(await readFile(join(dir, 'report.json'), 'utf8'));
  assert.equal(report.thresholds[0].scope.name, name); assert.equal(report.thresholds[1].actual, null);
  const html = await readFile(join(dir, 'report.html'), 'utf8');
  assert.match(html, /&lt;img/); assert.doesNotMatch(html, /<img|<script/);
  await writeFile(join(dir, 'bad.mjs'), `import {writeFileSync} from 'node:fs';export const options={iterations:1,scopedThresholds:[{scope:'typo'}]};export function setup(){writeFileSync('hook-ran','bad');}export default()=>{};`);
  assert.equal((await cli(['run', 'bad.mjs', '--no-env'])).code, 2);
  await assert.rejects(access(join(dir, 'hook-ran')));
});
