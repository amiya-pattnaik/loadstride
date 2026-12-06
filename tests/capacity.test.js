import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { capacityCriteria, linearFit, summarizeCalibration, projectCapacity, assessCalibration } from '../src/capacity-model.js';
import { parseProcessTable, processTree, parseAvailableMemory } from '../src/process-sampler.js';
import { calibrationSettings, calibrateBrowser, calibrationHtml } from '../src/calibration.js';

test('ps parsers handle macOS/Linux CPU clocks and select only generator descendants', () => {
  const rows = parseProcessTable('10 1 100 0:00.20\n11 10 200 00:02:03\n12 11 50 1-01:00:00\n99 1 400 0:01');
  assert.equal(rows[0].cpuSeconds, .2); assert.equal(rows[1].cpuSeconds, 123);
  assert.equal(rows[2].cpuSeconds, 90000);
  assert.equal(rows[0].rss, 102400);
  assert.deepEqual(processTree(rows, 10).map(row => row.pid), [10, 11, 12]);
  assert.throws(() => parseProcessTable('not a process table'));
});

test('available-memory estimates include reclaimable memory without double-counting purgeable pages', () => {
  assert.equal(parseAvailableMemory('MemFree: 8 kB\nMemAvailable: 1024 kB\n', 'linux').bytes, 1024 ** 2);
  const vm = 'Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free: 10.\nPages inactive: 20.\nPages speculative: 3.\nPages purgeable: 8.';
  assert.equal(parseAvailableMemory(vm, 'darwin').bytes, 33 * 16384);
  assert.throws(() => parseAvailableMemory('MemFree: 8 kB', 'linux'));
});

test('calibration settings reject ambiguous sweeps and bound repetition times', () => {
  assert.equal(calibrationSettings().repeats, 2);
  for (const settings of [{ levels: [10, 5] }, { levels: [1, 1] }, { levels: [] }, { levels: [NaN] }, { repeats: 0 }, { duration: '61s' }, { warmup: '31s' }]) assert.throws(() => calibrationSettings(settings));
  assert.equal(calibrationSettings({ warmup: '0' }).warmupMs, 0);
});

function fixture(vus = 1) {
  const report = { options: { engine: 'browser', vus }, metrics: { iterations: { count: vus * 2 }, browser_reqs: { count: vus * 2 }, browser_req_failed: { rate: 0 }, browser_page_errors: { count: 0 } },
    passed: true, interrupted: false, peakVUs: vus, generator: { eventLoopUtilization: .1, eventLoopDelayP99: 1 } };
  const resources = { samples: 10, maximumSampleGapMs: 510, error: null, cpuMeanCores: .2, peakTreeRssBytes: 256 * 1024 ** 2, minimumAvailableBytes: 1024 ** 3, peakHostCpuFraction: .1 };
  const hardware = { logicalCpus: 4, totalMemoryBytes: 8 * 1024 ** 3 };
  return { report, resources, hardware };
}

test('capacity gates reject failed/empty workloads and missing or saturated generator telemetry', () => {
  const { report, resources, hardware } = fixture();
  assert.equal(assessCalibration(report, resources, hardware).passed, true);
  for (const override of [{ error: 'ps failed' }, { samples: 2 }, { cpuMeanCores: 4 }, { maximumSampleGapMs: 4000 }, { minimumAvailableBytes: null }, { minimumAvailableBytes: 1 }, { peakTreeRssBytes: 8 * 1024 ** 3 }]) {
    assert.equal(assessCalibration(report, { ...resources, ...override }, hardware).passed, false);
  }
  assert.equal(assessCalibration({ ...report, passed: false }, resources, hardware).passed, false);
  assert.equal(assessCalibration({ ...report, metrics: { ...report.metrics, browser_reqs: { count: 0 } } }, resources, hardware).passed, false);
  assert.equal(assessCalibration({ ...report, metrics: { ...report.metrics, browser_req_failed: { rate: .01 } } }, resources, hardware).passed, false);
});

test('projections require repeatable measured levels and disclose extrapolation instead of claiming validation', () => {
  const runs = [1, 5, 10].flatMap(vus => [1, 2].map(repeat => ({ vus, repeat, assessment: { passed: true, checks: {} },
    resources: { cpuMeanCores: .2 + vus * .1, peakTreeRssBytes: 200 * 1024 ** 2 + vus * 50 * 1024 ** 2 } })));
  const summary = summarizeCalibration(runs, { repeats: 2, durationMs: 5000 });
  assert.equal(summary.highestObservedPassingVUs, 10); assert.ok(summary.model);
  const projection = projectCapacity({ kind: 'loadstride-calibration', version: 1, summary }, { logicalCpus: 8, totalMemoryBytes: 16 * 1024 ** 3 });
  assert.equal(projection.validated, false); assert.equal(projection.extrapolated, true);
  assert.ok(projection.estimatedResourceCeilingVUs > 10);
  assert.equal(summarizeCalibration(runs, { repeats: 2, durationMs: 1000 }).model, null);
  assert.equal(summarizeCalibration(runs.slice(0, 4), { repeats: 2, durationMs: 5000 }).model, null);
  assert.equal(linearFit([[1, 3], [2, 2], [3, 1]]), null);
  assert.equal(linearFit([[1, 2], [2, 2], [3, 2]]), null);
  const failed = [...runs, { vus: 20, repeat: 1, error: 'target unreachable' }];
  assert.equal(summarizeCalibration(failed, { repeats: 2, durationMs: 5000 }).highestObservedPassingVUs, 10);
  const bounded = projectCapacity({ kind: 'loadstride-calibration', version: 1, summary: summarizeCalibration(failed, { repeats: 2, durationMs: 5000 }) }, { logicalCpus: 8, totalMemoryBytes: 16 * 1024 ** 3 });
  assert.equal(bounded.sourceFirstFailedLevel.vus, 20);
  assert.match(bounded.sourceFailureWarning, /does not override/);
  assert.throws(() => projectCapacity({ kind: 'loadstride-calibration', version: 1, summary: { model: { cpu: { slope: -1 } } } }, { logicalCpus: 4, totalMemoryBytes: 8 * 1024 ** 3 }), /Invalid/);
});

test('real browser calibration preserves per-run reports, stops failures and handles cancellation', { skip: process.env.LOADSTRIDE_BROWSER_TESTS !== '1' && process.env.npm_lifecycle_event !== 'test:browser' }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'loadstride-calibration-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const server = createServer((req, res) => { res.setHeader('content-type', 'text/html'); res.end('<html><link rel="icon" href="data:,"><h1>Ready</h1></html>'); });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const script = join(dir, 'flow.mjs');
  await writeFile(script, `export const options={engine:'browser',timeout:'10s'};export default async({page,sleep})=>{await page.goto('http://127.0.0.1:${server.address().port}');await sleep(.05);}`);
  const result = await calibrateBrowser(script, { levels: [1], repeats: 1, duration: '1500ms', warmup: 0, reportDirectory: dir });
  assert.equal(result.suite.runs.length, 1);
  assert.ok(result.suite.runs[0].resources.samples >= 3);
  const report = JSON.parse(await readFile(join(result.directory, result.suite.runs[0].directory, 'report.json')));
  assert.equal(report.options.engine, 'browser'); assert.ok(report.metrics.iterations.count > 0);
  assert.match(await readFile(result.html, 'utf8'), /Browser capacity calibration/);
  assert.equal(result.suite.summary.model, null);
  await writeFile(script, `export const options={engine:'browser'};export default async()=>{throw new Error('broken flow')}`);
  const failed = await calibrateBrowser(script, { levels: [1, 2], repeats: 2, duration: '200ms', warmup: 0, reportDirectory: dir });
  assert.equal(failed.suite.runs.length, 1); assert.equal(failed.suite.summary.highestObservedPassingVUs, 0);
  const controller = new AbortController();
  controller.abort();
  const cancelled = await calibrateBrowser(script, { levels: [1], warmup: 0, reportDirectory: dir }, { signal: controller.signal });
  assert.equal(cancelled.suite.interrupted, true); assert.equal(cancelled.suite.runs.length, 0);
  await writeFile(script, `export const options={engine:'browser',iterations:1};export default async({page,sleep})=>{await page.goto('http://127.0.0.1:${server.address().port}');await sleep(.05);}`);
  const cli = fileURLToPath(new URL('../bin/loadstride.js', import.meta.url));
  const output = await promisify(execFile)(process.execPath, [cli, 'calibrate', script, '--no-env', '--vu-steps', '1', '--duration', '1500ms', '--warmup', '0', '--repeats', '1', '--browser-processes', '2', '--report-dir', dir])
    .catch(error => { if (error.code !== 1) throw error; return error; });
  assert.match(output.stdout, /Browser capacity calibration/);
  const cliSuite = JSON.parse(await readFile(/Calibration JSON: (.+)/.exec(output.stdout)[1], 'utf8'));
  assert.equal(cliSuite.runs.length, 1);
  assert.equal(cliSuite.runs[0].browser.processes, 2);
  assert.equal(cliSuite.config.durationMs, 1500);
  const running = new AbortController();
  const timer = setTimeout(() => running.abort(), 1500);
  try {
    const interrupted = await calibrateBrowser(script, { levels: [1, 2], repeats: 1, duration: '10s', warmup: 0, reportDirectory: dir }, { signal: running.signal });
    assert.equal(interrupted.suite.interrupted, true);
    assert.equal(interrupted.suite.runs.length, 1);
    assert.equal(interrupted.suite.summary.highestObservedPassingVUs, 0);
  } finally { clearTimeout(timer); }
  assert.doesNotMatch(calibrationHtml({ ...failed.suite, hardware: { ...failed.suite.hardware, cpuModel: '<script>bad</script>' } }), /<script>bad/);
});

test('capacity CLI prints unvalidated estimates and rejects unusable models or flags', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'loadstride-capacity-cli-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const execute = promisify(execFile);
  const cli = fileURLToPath(new URL('../bin/loadstride.js', import.meta.url));
  const file = join(dir, 'calibration.json');
  const runs = [1, 5, 10].flatMap(vus => [1, 2].map(repeat => ({ vus, repeat, assessment: { passed: true, checks: {} },
    resources: { cpuMeanCores: .2 + vus * .1, peakTreeRssBytes: 200 * 1024 ** 2 + vus * 50 * 1024 ** 2 } })));
  await writeFile(file, JSON.stringify({ kind: 'loadstride-calibration', version: 1, summary: summarizeCalibration(runs, { repeats: 2, durationMs: 5000 }) }));
  const { stdout } = await execute(process.execPath, [cli, 'capacity', file, '--cpus', '8', '--memory-gb', '16']);
  assert.match(stdout, /Unvalidated hardware planning estimate/);
  assert.match(stdout, /"validated": false/);
  await assert.rejects(execute(process.execPath, [cli, 'capacity', file, '--cpus', '0', '--memory-gb', '16']), error => error.code === 2);
  await assert.rejects(execute(process.execPath, [cli, 'calibrate', 'missing.mjs', '--vus', '5']), error => error.code === 2 && /Usage/.test(error.stderr));
  await writeFile(file, JSON.stringify({ kind: 'loadstride-calibration', version: 1, summary: { model: null } }));
  await assert.rejects(execute(process.execPath, [cli, 'capacity', file, '--cpus', '8', '--memory-gb', '16']), error => error.code === 2 && /no usable resource model/.test(error.stderr));
});
