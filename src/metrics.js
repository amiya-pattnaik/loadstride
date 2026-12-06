import { createHistogram } from 'node:perf_hooks';
import { CustomMetrics, histogramSummary, metricDefinitions } from './custom-metrics.js';
import { Breakdowns } from './breakdowns.js';

export class Metrics {
  constructor(definitions = {}) {
    this.custom = new CustomMetrics(definitions);
    this.breakdowns = new Breakdowns();
    this.latency = createHistogram();
    this.iterationLatency = createHistogram();
    this.peakVUs = 0;
    this.namedChecks = new Map();
    this.additionalChecks = { passed: 0, failed: 0 };
    this.requests = 0;
    this.failed = 0;
    this.bytes = 0;
    this.iterations = 0;
    this.iterationsStarted = 0;
    this.droppedIterations = 0;
    this.droppedByReason = { capacity: 0, scheduler: 0 };
    this.schedulingDelay = createHistogram();
    this.iterationErrors = 0;
    this.checks = { passed: 0, failed: 0 };
    this.statuses = {};
    this.errors = [];
  }
  check(name, passed) {
    this.breakdowns.check(passed);
    const field = passed ? 'passed' : 'failed';
    this.checks[field]++;
    if (!this.namedChecks.has(name) && this.namedChecks.size < 100) this.namedChecks.set(name, { passed: 0, failed: 0 });
    const counts = this.namedChecks.get(name) ?? this.additionalChecks;
    counts[field]++;
  }
  checkResults() {
    const rows = [...this.namedChecks].map(([name, counts]) => ({ name, ...counts }));
    if (this.additionalChecks.passed + this.additionalChecks.failed) rows.push({ name: '(additional check names)', ...this.additionalChecks });
    return rows;
  }
  iterationDuration(ms) {
    this.iterationLatency.record(Math.max(1, Math.round(ms * 1e6)));
  }
  error(error) {
    if (this.errors.length < 10) this.errors.push(String(error?.message ?? error));
  }
  request(ms, status, bytes, error, endpoint) {
    this.requests++;
    this.latency.record(Math.max(1, Math.round(ms * 1e6)));
    this.bytes += bytes;
    this.statuses[status] = (this.statuses[status] ?? 0) + 1;
    if (error || status < 200 || status >= 400) this.failed++;
    if (error) this.error(error);
    if (endpoint) this.breakdowns.request('http', endpoint, ms, status, bytes, Boolean(error || status < 200 || status >= 400));
  }
  merge(other) {
    for (const field of ['requests', 'failed', 'bytes', 'iterations', 'iterationsStarted', 'droppedIterations', 'iterationErrors']) this[field] += other[field];
    this.latency.add(other.latency);
    this.iterationLatency.add(other.iterationLatency);
    this.schedulingDelay.add(other.schedulingDelay);
    for (const reason of ['capacity', 'scheduler']) this.droppedByReason[reason] += other.droppedByReason[reason];
    for (const [status, count] of Object.entries(other.statuses)) this.statuses[status] = (this.statuses[status] ?? 0) + count;
    for (const [name, counts] of other.namedChecks) {
      if (!this.namedChecks.has(name) && this.namedChecks.size < 100) this.namedChecks.set(name, { passed: 0, failed: 0 });
      const destination = this.namedChecks.get(name) ?? this.additionalChecks;
      destination.passed += counts.passed; destination.failed += counts.failed;
    }
    this.additionalChecks.passed += other.additionalChecks.passed;
    this.additionalChecks.failed += other.additionalChecks.failed;
    this.checks.passed += other.checks.passed; this.checks.failed += other.checks.failed;
    for (const error of other.errors) this.error(error);
    this.custom.merge(other.custom);
    this.breakdowns.merge(other.breakdowns);
  }
  summary(seconds) {
    const count = this.requests;
    const totalChecks = this.checks.passed + this.checks.failed;
    return {
      ...this.custom.summary(seconds),
      http_reqs: { count, rate: count / seconds },
      http_req_failed: { count: this.failed, rate: count ? this.failed / count : 0 },
      http_req_duration: histogramSummary(this.latency),
      iteration_duration: histogramSummary(this.iterationLatency),
      scheduling_delay: histogramSummary(this.schedulingDelay),
      iterations_started: { count: this.iterationsStarted, rate: this.iterationsStarted / seconds },
      dropped_iterations: { count: this.droppedIterations, rate: this.droppedIterations / seconds },
      iterations: { count: this.iterations, rate: this.iterations / seconds },
      iteration_errors: { count: this.iterationErrors },
      checks: { ...this.checks, rate: totalChecks ? this.checks.passed / totalChecks : 0 },
      data_received: { bytes: this.bytes, rate: this.bytes / seconds },
    };
  }
}

export function compileThresholds(thresholds, definitions = {}) {
  const fields = {
    http_reqs: ['count', 'rate'], http_req_failed: ['count', 'rate'],
    http_req_duration: ['min', 'avg', 'max', 'p(50)', 'p(95)', 'p(99)'],
    iteration_duration: ['min', 'avg', 'max', 'p(50)', 'p(95)', 'p(99)'],
    iterations: ['count', 'rate'], iteration_errors: ['count'],
    iterations_started: ['count', 'rate'], dropped_iterations: ['count', 'rate'],
    scheduling_delay: ['min', 'avg', 'max', 'p(50)', 'p(95)', 'p(99)'],
    checks: ['passed', 'failed', 'rate'], data_received: ['bytes', 'rate'],
  };
  for (const [name, type] of Object.entries(metricDefinitions(definitions))) {
    fields[name] = type === 'counter' ? ['count', 'rate'] : type === 'rate' ? ['count', 'passed', 'failed', 'rate']
      : ['min', 'avg', 'max', 'p(50)', 'p(95)', 'p(99)'];
  }
  if (!thresholds || typeof thresholds !== 'object' || Array.isArray(thresholds)) throw new Error('thresholds must be an object');
  return Object.entries(thresholds).flatMap(([metric, expressions]) => {
    if (!Array.isArray(expressions) || expressions.length === 0) throw new Error(`Thresholds for ${metric} must be a nonempty array`);
    return expressions.map(expression => {
      const match = /^(p\(\d+\)|[a-z_]+)\s*(<=|>=|<|>|==)\s*(\d+(?:\.\d+)?)$/.exec(expression);
      if (!match || !fields[metric]?.includes(match[1])) throw new Error(`Invalid threshold: ${metric}: ${expression}`);
      return { metric, expression, field: match[1], operator: match[2], expected: Number(match[3]) };
    });
  });
}

export function evaluateThresholds(rules, metrics) {
  const compare = { '<': (a,b) => a < b, '<=': (a,b) => a <= b, '>': (a,b) => a > b, '>=': (a,b) => a >= b, '==': (a,b) => a === b };
  return rules.map(rule => {
    const actual = metrics[rule.metric][rule.field];
    // A latency threshold without any observations cannot establish success.
    const sampled = ['http_req_duration', 'iteration_duration', 'scheduling_delay'].includes(rule.metric) || ['rate', 'trend'].includes(metrics[rule.metric].type);
    const observed = !sampled || metrics[rule.metric].count > 0;
    return { ...rule, actual, passed: observed && compare[rule.operator](actual, rule.expected) };
  });
}
