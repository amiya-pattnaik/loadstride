import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink, utimes, truncate } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startReportServer } from '../src/report-server.js';
import { htmlReportWithStylesheet } from '../src/report.js';
import { run } from '../src/index.js';

async function temporary(t) {
  const root = await mkdtemp(join(tmpdir(), 'loadstride-report-server-'));
  t.after(() => rm(root, { recursive: true, force: true })); return root;
}
const native = (overrides = {}) => ({ version: 1, passed: true, duration: 1.5,
  options: { engine: 'http', executor: 'constant-vus', vus: 2 }, metrics: { http_reqs: { count: 12 } }, ...overrides });
async function fixture(root, directory, report = native(), html = '<!doctype html><html><body>Saved report</body></html>') {
  const path = join(root, directory); await mkdir(path, { recursive: true });
  await writeFile(join(path, 'report.json'), JSON.stringify(report)); await writeFile(join(path, 'report.html'), html);
  return path;
}
async function hosted(t, root, options = {}) {
  const instance = await startReportServer({ directory: root, port: 0, cacheMs: 0, ...options });
  t.after(() => instance.close()); return instance;
}

test('report index discovers completed pairs, sorts by save time, escapes labels and supports filtering/latest/HEAD', async t => {
  const root = await temporary(t);
  const old = await fixture(root, 'api/old', native({ passed: false }));
  await utimes(join(old, 'report.json'), new Date('2026-01-01'), new Date('2026-01-01'));
  await fixture(root, 'browser/case-<img onerror=x>', native({ options: { engine: 'browser', executor: 'constant-vus', vus: 3 }, metrics: { http_reqs: { count: 0 }, browser_reqs: { count: 8 } } }));
  await fixture(root, 'partial', native(), '<html>still writing');
  await fixture(root, 'invalid'); await writeFile(join(root, 'invalid/report.json'), '{');
  await fixture(root, 'unrelated', { name: 'package', version: 1, passed: true });
  const instance = await hosted(t, root);
  assert.equal(instance.server.address().address, '127.0.0.1');
  const catalog = await (await fetch(instance.url + '/api/reports')).json();
  assert.equal(catalog.reports.length, 2); assert.equal(catalog.reports[0].requests, 8);
  assert.equal(catalog.reports[1].status, 'FAIL'); assert.equal(catalog.reports[1].vus, 2);
  assert.doesNotMatch(JSON.stringify(catalog), new RegExp(root));
  const response = await fetch(instance.url + '/'); const html = await response.text();
  assert.match(html, /LoadStride/); assert.match(html, /&lt;img/); assert.doesNotMatch(html, /<img|<script/);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.match(response.headers.get('content-security-policy'), /default-src 'none'/);
  const filtered = await (await fetch(instance.url + '/?q=old')).text();
  assert.match(filtered, /api\/old/); assert.doesNotMatch(filtered, /case-&lt;img/);
  const latest = await fetch(instance.url + '/latest', { redirect: 'manual' });
  assert.equal(latest.status, 302); assert.equal(latest.headers.get('location'), catalog.reports[0].html);
  const report = await fetch(instance.url + catalog.reports[0].html); assert.match(await report.text(), /Saved report/);
  const head = await fetch(instance.url + catalog.reports[0].html, { method: 'HEAD' });
  assert.equal(head.status, 200); assert.equal(await head.text(), '');
  assert.ok(Number(head.headers.get('content-length')) > 0);
});

test('saved-date groups paginate newest first and preserve date/search filters without changing report access', async t => {
  const root = await temporary(t);
  for (let i = 0; i < 57; i++) {
    const path = await fixture(root, `checkout/run-${String(i).padStart(2, '0')}`);
    const saved = new Date(i < 55 ? `2026-12-05T12:00:${String(i).padStart(2, '0')}Z` : '2026-09-01T23:59:59Z');
    await utimes(join(path, 'report.json'), saved, saved);
  }
  const instance = await hosted(t, root);
  const page = async query => (await fetch(instance.url + '/' + query)).text();
  const first = await page('');
  assert.equal((first.match(/<tr><td>/g) ?? []).length, 50);
  assert.match(first, /Page 1 of 2 · 57 matching runs/);
  assert.match(first, /<details class="date-group" open>/);
  assert.ok(first.indexOf('checkout/run-54') < first.indexOf('checkout/run-53'));
  assert.doesNotMatch(first, /checkout\/run-00/);
  const second = await page('?page=2');
  assert.equal((second.match(/<tr><td>/g) ?? []).length, 7);
  assert.match(second, /<details class="date-group"><summary>Saved · <time datetime="2026-09-01">/);
  assert.ok(second.indexOf('datetime="2026-12-05"') < second.indexOf('datetime="2026-09-01"'));
  assert.match(second, /rel="prev">Newer/);
  const dated = await page('?q=checkout&date=2026-12-05');
  assert.match(dated, /55 matching runs/);
  assert.match(dated, /href="\/\?q=checkout&amp;date=2026-12-05&amp;page=2"/);
  assert.equal(((await page('?date=2026-09-01')).match(/<tr><td>/g) ?? []).length, 2);
  assert.match(await page('?date=2026-01-01'), /No matching completed reports/);
  assert.match(await page('?page=999999999'), /Page 2 of 2/);
  for (const query of ['?page=-1', '?page=Infinity', '?page=1000000000', '?date=2026-02-30', '?date=%22%3E%3Cscript%3E']) {
    const html = await page(query);
    assert.match(html, /Page 1 of 2 · 57 matching runs/);
    assert.doesNotMatch(html, /<script/);
  }
  const metadata = await (await fetch(instance.url + '/api/reports?page=2&date=2026-09-01')).json();
  assert.equal(metadata.reports.length, 57);
  assert.equal((await fetch(instance.url + '/reports/checkout/run-00/report.html')).status, 200);
  const latest = await fetch(instance.url + '/latest?date=2026-09-01', { redirect: 'manual' });
  assert.equal(latest.headers.get('location'), '/reports/checkout/run-54/report.html');
});

test('scripts outside starter-kit write to a custom report root which the server discovers', async t => {
  const root = await temporary(t);
  const scripts = join(root, 'application-scripts'), reports = join(root, 'shared-results');
  await mkdir(scripts);
  const script = join(scripts, 'checkout.mjs');
  await writeFile(script, 'export const options = { vus: 1, iterations: 1 }; export default function () {}');
  const cli = fileURLToPath(new URL('../bin/loadstride.js', import.meta.url));
  const child = spawn(process.execPath, [cli, 'run', script, '--no-env', '--report-dir', join(reports, 'shop')], { cwd: root });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { output += chunk; });
  assert.equal((await once(child, 'close'))[0], 0, output);
  const instance = await hosted(t, reports);
  const metadata = await (await fetch(instance.url + '/api/reports')).json();
  assert.equal(metadata.reports.length, 1);
  assert.match(metadata.reports[0].directory, /^shop\/run-/);
  assert.equal((await fetch(instance.url + metadata.reports[0].html)).status, 200);
  assert.equal((await fetch(instance.url + metadata.reports[0].json)).status, 200);
  assert.equal((await fetch(instance.url + '/reports/application-scripts/checkout.js')).status, 404);
});

test('server is read-only and does not expose arbitrary files, traversal or symlinked reports/assets', async t => {
  const root = await temporary(t), outside = await temporary(t);
  await fixture(root, 'run'); await fixture(outside, 'private');
  await writeFile(join(root, '.env'), 'SECRET=not-for-sharing');
  await writeFile(join(root, 'run/console.txt'), 'private console');
  await symlink(join(outside, 'private'), join(root, 'linked-directory'));
  await mkdir(join(root, 'linked-file'));
  await symlink(join(outside, 'private/report.json'), join(root, 'linked-file/report.json'));
  await writeFile(join(root, 'linked-file/report.html'), '<html></html>');
  await symlink(join(root, '.env'), join(root, 'run/report.html.css'));
  const instance = await hosted(t, root);
  const urls = ['/.env', '/reports/.env', '/reports/run/console.txt', '/reports/linked-directory/report.html',
    '/reports/linked-file/report.json', '/reports/run/report.html.css', '/reports/%2e%2e%2f.env',
    '/reports/run/%2e%2e%2f%2e%2e%2f.env', '/reports/run%5c..%5c.env', '/reports/run/%00report.json'];
  for (const url of urls) {
    const response = await fetch(instance.url + url); assert.equal(response.status, 404, url);
    assert.doesNotMatch(await response.text(), /SECRET|private console/);
  }
  assert.equal((await fetch(instance.url + '/reports/%ZZ/report.html')).status, 400);
  const before = await readFile(join(root, 'run/report.json'), 'utf8');
  for (const method of ['POST', 'PUT', 'DELETE']) {
    const response = await fetch(instance.url + '/reports/run/report.json', { method });
    assert.equal(response.status, 405); assert.equal(response.headers.get('allow'), 'GET, HEAD');
  }
  assert.equal(await readFile(join(root, 'run/report.json'), 'utf8'), before);
});

test('empty roots and direct-root pairs work, and capacity benchmarks are labeled as accounting assessments', async t => {
  const root = await temporary(t); const instance = await hosted(t, root);
  assert.match(await (await fetch(instance.url)).text(), /No matching completed reports/);
  assert.equal((await fetch(instance.url + '/latest')).status, 404);
  await fixture(root, '', native({ interrupted: true, passed: false }));
  let data = await (await fetch(instance.url + '/api/reports')).json();
  assert.equal(data.reports[0].status, 'INTERRUPTED'); assert.equal(data.reports[0].html, '/reports/report.html');
  await fixture(root, 'benchmarks/capacity', { version: 1, kind: 'capacity', passed: true, results: [
    { generator: { report: { duration: 2, metrics: { http_reqs: { count: 50 } } } } },
  ] });
  data = await (await fetch(instance.url + '/api/reports')).json();
  const benchmark = data.reports.find(row => row.directory.includes('capacity'));
  assert.equal(benchmark.status, 'ACCOUNTING PASS'); assert.equal(benchmark.requests, 50);
});

test('external CSS reports preserve markup and load CSS through the report server', async t => {
  const report = await run({ options: { iterations: 1 }, default() {} });
  const assets = htmlReportWithStylesheet(report);
  assert.match(assets.html, /href="report.html.css"/); assert.doesNotMatch(assets.html, /<style|style=|<script/);
  assert.match(assets.css, /\.panel/);
  const root = await temporary(t); await fixture(root, 'ci', report, assets.html);
  await writeFile(join(root, 'ci/report.html.css'), assets.css);
  const instance = await hosted(t, root);
  const css = await fetch(instance.url + '/reports/ci/report.html.css');
  assert.match(css.headers.get('content-type'), /text\/css/); assert.equal(await css.text(), assets.css);
  assert.equal((await fetch(instance.url + '/reports/ci/report.json')).status, 200);
});

test('catalog bounds JSON size and traversal depth, and reports omitted runs without serving them', async t => {
  const root = await temporary(t);
  await fixture(root, 'valid');
  const oversized = await fixture(root, 'oversized');
  await truncate(join(oversized, 'report.json'), 21 * 1024 * 1024);
  await fixture(root, Array(11).fill('deep').join('/'));
  const instance = await hosted(t, root);
  const data = await (await fetch(instance.url + '/api/reports')).json();
  assert.equal(data.limited, true); assert.equal(data.reports.length, 1);
  assert.equal((await fetch(instance.url + '/reports/oversized/report.json')).status, 404);
});

test('report server validates root/options and CLI starts/stops without loading env or accepting load flags', async t => {
  const root = await temporary(t);
  await assert.rejects(startReportServer({ directory: join(root, 'missing') }));
  await writeFile(join(root, 'file'), 'x'); await assert.rejects(startReportServer({ directory: join(root, 'file') }));
  for (const input of [{ port: -1 }, { port: 65536 }, { port: 1.5 }, { host: 'bad\nhost' }]) await assert.rejects(startReportServer({ directory: root, ...input }));
  const cliPath = fileURLToPath(new URL('../bin/loadstride.js', import.meta.url));
  await writeFile(join(root, '.env'), 'THIS IS NOT A VALID ENV FILE');
  const child = spawn(process.execPath, [cliPath, 'report', 'serve', '.', '--port', '0'], { cwd: root });
  const closed = once(child, 'close'); t.after(() => { if (child.exitCode === null) child.kill(); });
  let output = '';
  const url = await new Promise((done, reject) => {
    child.stdout.on('data', chunk => { output += chunk; const match = output.match(/Report server: (http:\/\/127\.0\.0\.1:\d+)/); if (match) done(match[1]); });
    child.once('error', reject); child.once('exit', code => reject(new Error('Server exited early: ' + code)));
  });
  assert.equal((await fetch(url)).status, 200); child.kill('SIGTERM');
  assert.equal((await closed)[0], 0);
  for (const args of [['report', 'serve', '.', '--vus', '2'], ['report', 'serve', '.', '--port', ''], ['run', 'missing.js', '--port', '8080'], ['run', 'missing.js', '--html-external-css']]) {
    const bad = spawn(process.execPath, [cliPath, ...args], { cwd: root, stdio: 'ignore' });
    assert.equal((await once(bad, 'close'))[0], 2);
  }
});

test('saved comparisons and trends use labeled groups, the latest ten runs and browser request metrics', async t => {
  const root = await temporary(t);
  const metrics = {
    http_reqs: { count: 0, rate: 0 },
    browser_reqs: { count: 10, rate: 2 },
    browser_req_failed: { rate: 0.1 },
    browser_req_duration: { count: 10, 'p(95)': 15, 'p(99)': 20 },
  };
  for (let i = 0; i < 14; i++) {
    const labels = i === 13 ? undefined : { testName: 'checkout', environment: i === 12 ? 'prod' : 'stage' };
    const runMetrics = i === 6 ? { ...metrics, browser_reqs: { count: 0, rate: 0 } } : metrics;
    const dir = await fixture(root, 'sample-' + i, native({ metrics: runMetrics, labels,
      options: { executor: 'constant-vus', engine: 'browser', vus: i === 11 ? 2 : 1 } }));
    const date = new Date(Date.UTC(2026, 5, i + 1));
    await utimes(join(dir, 'report.json'), date, date);
  }
  const { url } = await hosted(t, root);
  const trend = await (await fetch(url + '/trends?' + new URLSearchParams({ group: JSON.stringify(['checkout', 'stage']) }))).text();
  assert.match(trend, /Latest 10 indexed runs/);
  assert.match(trend, /Workload changed/);
  const latencyChart = trend.slice(0, trend.indexOf('</svg>'));
  assert.equal((latencyChart.match(/<line class="segment/g) ?? []).length, 7);
  assert.match(latencyChart, /class="segment changed"/);
  const catalog = await (await fetch(url)).text();
  assert.match(catalog, /Compare with…/);
  const from = new URLSearchParams({ from: '/reports/sample-13/report.json' });
  const picker = await (await fetch(url + '/compare?' + from)).text();
  assert.match(picker, /name="baseline">.*value="\/reports\/sample-13\/report.json" selected/);
  assert.match(trend, /15\.00/);
  assert.match(trend, /sample-11\/report.html/);
  assert.doesNotMatch(trend, /sample-(?:0|1|12|13)\/report.html/);
  const compare = new URLSearchParams({ baseline: '/reports/sample-13/report.json', current: '/reports/sample-11/report.json' });
  const html = await (await fetch(url + '/compare?' + compare)).text();
  assert.match(html, /Workload differs: vus/);
  assert.match(html, /sample-13\/report.html">Baseline report/);
  assert.match(html, /sample-11\/report.html">Current report/);
  assert.match(html, /10\.00 %/);
  compare.set('current', '/unknown');
  assert.equal((await fetch(url + '/compare?' + compare)).status, 400);
  assert.equal((await fetch(url + '/trends?group=missing')).status, 404);
});
