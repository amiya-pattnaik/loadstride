import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { Metrics } from '../src/metrics.js';
import { percentile, median, assessAccounting, assessAccuracy, assessCapacity, capacitySummary } from '../benchmarks/analysis.js';
import { benchmarkHtml } from '../benchmarks/report.js';

function fixture(count = 60) {
  const metrics = new Metrics();
  const reference = [];
  for (let i = 1; i <= count; i++) {
    metrics.request(i, i % 5 === 0 ? 500 : 200, 1024);
    metrics.iterationDuration(i + .01);
    reference.push({ duration: i, externalDuration: i + .01, status: i % 5 === 0 ? 500 : 200, bytes: 1024, error: null });
  }
  metrics.iterations = metrics.iterationsStarted = count;
  const report = { duration: 1, interrupted: false, metrics: metrics.summary(1), generator: { eventLoopUtilization: .1, eventLoopDelayP99: 20 } };
  const target = { received: count, completed: count, failed: Math.floor(count / 5), aborted: 0, active: 0,
    payloadBytes: count * 1024, eventLoopUtilization: .1, eventLoopDelayP99: 20 };
  return { report, target, reference };
}

test('accuracy reference follows HDR rank rounding and repeated-run medians average even samples', () => {
  const { report, target, reference } = fixture();
  const assessment = assessAccuracy(report, target, reference, { iterations: 60, failureEvery: 5, delayMs: 0, bodyDelayMs: 0, payloadBytes: 1024 });
  assert.equal(assessment.passed, true);
  assert.equal(percentile(reference.map(s => s.duration), 99), 59);
  assert.ok(Math.abs(report.metrics.http_req_duration['p(99)'] - 59) < .05);
  assert.equal(median([90, 100]), 95);
  assert.equal(median([100, 90, 80]), 90);
  assert.equal(percentile([], 99), null);
});

test('accounting flags lost responses, payload mismatches, and missing arrival slots', () => {
  const { report, target } = fixture();
  assert.equal(assessAccounting(report, target, 1024).passed, true);
  assert.equal(assessAccounting(report, { ...target, completed: 59 }, 1024).passed, false);
  assert.equal(assessAccounting(report, target, 10).checks.responseBytes, false);
  report.scheduler = { plannedIterations: 61 };
  assert.equal(assessAccounting(report, target, 1024).checks.arrivalSlots, false);
});

test('capacity requires delivery and headroom across every repetition', () => {
  const { report, target } = fixture(100);
  report.metrics.http_req_failed.count = 0; target.failed = 0;
  report.scheduler = { plannedIterations: 100 };
  const within = assessCapacity(report, target, { payloadBytes: 1024 });
  assert.equal(within.sustainable, true);
  const targetBusy = assessCapacity(report, { ...target, eventLoopUtilization: .95 }, { payloadBytes: 1024 });
  assert.equal(targetBusy.sustainable, false);
  report.scheduler.plannedIterations = 200;
  report.metrics.dropped_iterations.count = 100;
  const limited = assessCapacity(report, target, { payloadBytes: 1024 });
  assert.equal(limited.accounting.passed, true);
  assert.equal(limited.sustainable, false);
  assert.equal(limited.deliveredFraction, .5);
  const results = [
    { config: { rate: 100 }, assessment: within, generator: { report } },
    { config: { rate: 100 }, assessment: limited, generator: { report } },
  ];
  assert.equal(capacitySummary(results).highestObservedSustainableRate, 0);
});

test('benchmark HTML escapes metadata and test labels without external assets', () => {
  const suite = { kind: 'accuracy', passed: false, generatedAt: 'now', environment: { node: '20', platform: '<script>bad</script>', arch: 'arm64' }, methodology: {}, results: [] };
  const html = benchmarkHtml(suite);
  assert.match(html, /&lt;script&gt;bad&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<script|<link|src="https?:/);
});

test('benchmark CLI refuses invalid flags and existing output directories', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'loadstride-benchmark-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  async function cli(args) {
    const child = spawn(process.execPath, [fileURLToPath(new URL('../benchmarks/run.js', import.meta.url)), ...args]);
    let stderr = ''; child.stderr.on('data', chunk => stderr += chunk); child.stdout.resume();
    const [code] = await once(child, 'close'); return { code, stderr };
  }
  assert.equal((await cli(['accuracy', '--duration', '1s'])).code, 2);
  assert.equal((await cli(['capacity', '--rates', '100,100'])).code, 2);
  assert.equal((await cli(['capacity', '--out', dir])).code, 2);
  assert.equal((await cli(['capacity', '--unknown'])).code, 2);
  assert.equal((await cli(['capacity', '--scheduling', 'invalid'])).code, 2);
  assert.equal((await cli(['accuracy', '--scheduling', 'precision'])).code, 2);
});

test('separate target/generator benchmark verifies stream timing, known errors, counts, and artifacts', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'loadstride-benchmark-accuracy-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const out = join(dir, 'results');
  const child = spawn(process.execPath, [fileURLToPath(new URL('../benchmarks/run.js', import.meta.url)), 'accuracy', '--out', out]);
  let stdout = '', stderr = '';
  child.stdout.on('data', chunk => stdout += chunk); child.stderr.on('data', chunk => stderr += chunk);
  const [code] = await once(child, 'close');
  assert.equal(code, 0, stdout + stderr);
  assert.match(stdout, /LoadStride · accuracy benchmark/);
  assert.match(stdout, /\|_____\\___\//);
  assert.match(stdout, /http_req_duration\.+:/);
  assert.match(stdout, /Benchmark checks/);
  assert.match(stdout, /ACCURACY PASS/);
  const report = JSON.parse(await readFile(join(out, 'report.json'), 'utf8'));
  assert.equal(report.passed, true);
  assert.equal(report.results.length, 3);
  assert.ok(report.results.every(r => r.generator.resources.pid !== r.target.pid));
  assert.ok(report.environment.sourceSha256);
  assert.equal(report.results[1].assessment.checks.heldDelayIncluded, true);
  assert.equal(report.results[2].generator.report.metrics.http_req_failed.count, 8);
  assert.match(await readFile(join(out, 'report.html'), 'utf8'), /streamed-body-delay/);
});
