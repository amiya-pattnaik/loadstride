import test from 'node:test';
import assert from 'node:assert/strict';
import { run } from '../src/index.js';
import { Metrics, compileThresholds, evaluateThresholds } from '../src/metrics.js';
import { consoleReport } from '../src/console-report.js';

test('named checks keep aggregate accounting and cap distinct labels', () => {
  const m = new Metrics();
  m.check('status is 200', true);
  m.check('status is 200', false);
  for (let i = 0; i < 150; i++) m.check(`check ${i}`, true);
  const rows = m.checkResults();
  assert.equal(m.namedChecks.size, 100);
  assert.equal(rows.length, 101);
  assert.deepEqual(rows[0], { name: 'status is 200', passed: 1, failed: 1 });
  assert.equal(rows.reduce((sum, row) => sum + row.passed, 0), m.checks.passed);
  assert.equal(rows.reduce((sum, row) => sum + row.failed, 0), m.checks.failed);
});

test('iteration timing includes failed attempts and named checks handle predicate errors', async () => {
  const report = await run({ options: { vus: 2, iterations: 4 },
    default: async ({ iteration, check, sleep }) => {
      check(iteration, { 'iteration is even': value => value % 2 === 0,
        'invalid predicate': () => { throw Error('check error'); } });
      await sleep(0.005);
      if (iteration === 0) throw Error('iteration error');
    },
  });
  assert.equal(report.metrics.iteration_duration.count, 4);
  assert.ok(report.metrics.iteration_duration.min >= 1);
  assert.equal(report.metrics.iterations.count, 3);
  assert.equal(report.metrics.iteration_errors.count, 1);
  assert.equal(report.peakVUs, 2);
  assert.deepEqual(report.checkResults[0], { name: 'iteration is even', passed: 2, failed: 2 });
  assert.deepEqual(report.checkResults[1], { name: 'invalid predicate', passed: 0, failed: 4 });
  assert.equal(report.passed, false);
});

test('iteration-duration thresholds evaluate samples and fail without observations', () => {
  const m = new Metrics();
  const rules = compileThresholds({ iteration_duration: ['p(99)<50'] });
  assert.equal(evaluateThresholds(rules, m.summary(1))[0].passed, false);
  m.iterationDuration(20);
  assert.equal(evaluateThresholds(rules, m.summary(1))[0].passed, true);
});

test('console renders measured trends, counts, named results, drops, and peak concurrency', async () => {
  const report = await run({ options: { iterations: 1 },
    default: ({ check }) => check(true, { 'status is 200': value => value }),
  });
  // Populate a real measurement accumulator to exercise the renderer's HTTP rows.
  const measured = new Metrics();
  measured.request(25, 200, 2048);
  measured.iterationDuration(30);
  measured.iterations = 1;
  measured.iterationsStarted = 1;
  measured.check('status is 200', true);
  report.metrics = measured.summary(2);
  const output = consoleReport(report, { stream: { isTTY: false } });
  assert.match(output, /done \[=+\]/);
  assert.match(output, /✓ status is 200/);
  assert.match(output, /checks\.+: 100.00%  ✓ 1  ✗ 0/);
  assert.match(output, /data_received\.+: 2.00 KiB  1.00 KiB\/s/);
  assert.match(output, /http_req_duration\.+: avg=.*min=.*med=.*max=.*p\(95\)=.*p\(99\)=/);
  assert.match(output, /http_reqs\.+: 1  0.50\/s/);
  assert.match(output, /vus\.+: peak=1/);
  assert.doesNotMatch(output, /http_req_tls|http_req_connecting|data_sent|\u001b/);
  report.scheduler = { plannedIterations: 3, consideredIterations: 3, droppedByReason: { capacity: 1, scheduler: 1 } };
  report.options = { ...report.options, executor: 'constant-arrival-rate', rate: 10, maxVUs: 5 };
  report.metrics.dropped_iterations = { count: 2, rate: 1 };
  assert.match(consoleReport(report), /capacity=1  scheduler=1/);
});

test('console sanitizes control characters and preserves truthful interrupted progress', async () => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20);
  let report;
  try {
    report = await run({ options: { duration: '1s' }, default: async ({ sleep }) => sleep(10) }, {}, { signal: controller.signal });
  } finally { clearTimeout(timer); }
  report.checkResults = [{ name: '\u001b[2J\nunsafe', passed: 0, failed: 1 }];
  report.errors = ['\u001b[31mmessage\nnext'];
  const text = consoleReport(report, { stream: { isTTY: false } });
  assert.match(text, /INTERRUPTED/);
  assert.match(text, /interrupted \[[=-]*-[=-]*\]/);
  assert.doesNotMatch(text, /\u001b/);
});
