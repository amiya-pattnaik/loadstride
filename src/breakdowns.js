import { AsyncLocalStorage } from 'node:async_hooks';
import { createHistogram, performance } from 'node:perf_hooks';
import { histogramSummary } from './custom-metrics.js';

export const breakdownLimit = 100;
const labelLimit = 200;

export function metricLabel(name) {
  if (typeof name !== 'string' || !name.trim() || name.length > labelLimit || /[\u0000-\u001f\u007f-\u009f]/.test(name)) {
    throw new Error('Metric name must be a nonempty string of at most 200 characters without control characters');
  }
  return name.trim();
}

export function endpointLabel(method, url, name) {
  if (name !== undefined) return { method: String(method).toUpperCase(), name: metricLabel(name) };
  let path;
  try { const target = new URL(url); path = `${target.origin}${target.pathname}`; }
  catch { path = '(invalid URL)'; }
  return { method: String(method).toUpperCase(), name: path.slice(0, labelLimit) };
}

const bucket = identity => ({ ...identity, count: 0, failed: 0, bytes: 0,
  checks: { passed: 0, failed: 0 }, statuses: new Map(), histogram: createHistogram() });
function add(target, source) {
  target.count += source.count; target.failed += source.failed; target.bytes += source.bytes;
  target.checks.passed += source.checks.passed; target.checks.failed += source.checks.failed;
  target.histogram.add(source.histogram);
  for (const [status, count] of source.statuses) target.statuses.set(status, (target.statuses.get(status) ?? 0) + count);
}
function sample(target, ms, failed) {
  target.count++;
  if (failed) target.failed++;
  target.histogram.record(Math.max(1, Math.round(ms * 1e6)));
}
function summary(value, seconds) {
  return { count: value.count, rate: value.count / seconds, failed: value.failed,
    failureRate: value.count ? value.failed / value.count : 0, duration: histogramSummary(value.histogram) };
}

export class Breakdowns {
  constructor() {
    this.endpoints = new Map(); this.endpointOverflow = new Map();
    this.transactions = new Map(); this.transactionOverflow = undefined;
    this.scope = new AsyncLocalStorage();
  }
  reserve(scopes) {
    for (const scope of scopes) {
      const map = scope.type === 'endpoint' ? this.endpoints : this.transactions;
      const key = scope.type === 'endpoint' ? JSON.stringify([scope.source, scope.method, scope.name]) : scope.name;
      if (!map.has(key)) {
        if (map.size >= breakdownLimit) throw new Error(`Scoped thresholds exceed the ${breakdownLimit} ${scope.type} label limit`);
        // Reserve the label slot, allocating a histogram only when observed.
        map.set(key, undefined);
      }
    }
  }
  endpoint(identity, overflow = false) {
    const key = JSON.stringify([identity.source, identity.method, identity.name]);
    if (!overflow && this.endpoints.has(key)) {
      if (!this.endpoints.get(key)) this.endpoints.set(key, bucket(identity));
      return this.endpoints.get(key);
    }
    if (!overflow && this.endpoints.size < breakdownLimit) {
      const value = bucket(identity); this.endpoints.set(key, value); return value;
    }
    if (!this.endpointOverflow.has(identity.source)) this.endpointOverflow.set(identity.source,
      bucket({ source: identity.source, method: '*', name: '(other endpoints)', overflow: true }));
    return this.endpointOverflow.get(identity.source);
  }
  request(source, identity, ms, status, bytes, failed) {
    const value = this.endpoint({ source, ...identity });
    sample(value, ms, failed); value.bytes += bytes;
    value.statuses.set(String(status), (value.statuses.get(String(status)) ?? 0) + 1);
  }
  transactionBucket(name, overflow = false) {
    if (!overflow && this.transactions.has(name)) {
      if (!this.transactions.get(name)) this.transactions.set(name, bucket({ name }));
      return this.transactions.get(name);
    }
    if (!overflow && this.transactions.size < breakdownLimit) {
      const value = bucket({ name }); this.transactions.set(name, value); return value;
    }
    return this.transactionOverflow ??= bucket({ name: '(other transactions)', overflow: true });
  }
  check(passed) {
    for (const frame of this.scope.getStore() ?? []) {
      if (frame.closed) continue;
      frame.checks[passed ? 'passed' : 'failed']++;
      if (!passed) frame.failed = true;
    }
  }
  async transaction(name, callback) {
    name = metricLabel(name);
    if (typeof callback !== 'function') throw new Error('transaction expects a callback function');
    const parents = this.scope.getStore() ?? [];
    const frame = { failed: false, closed: false, checks: { passed: 0, failed: 0 } };
    const started = performance.now();
    try { return await this.scope.run([...parents, frame], callback); }
    catch (error) {
      frame.failed = true;
      for (const parent of parents) if (!parent.closed) parent.failed = true;
      throw error;
    } finally {
      frame.closed = true;
      const value = this.transactionBucket(name);
      sample(value, performance.now() - started, frame.failed);
      value.checks.passed += frame.checks.passed; value.checks.failed += frame.checks.failed;
    }
  }
  merge(other) {
    for (const value of [...other.endpoints.values(), ...other.endpointOverflow.values()].filter(Boolean)) {
      add(this.endpoint({ source: value.source, method: value.method, name: value.name }, value.overflow), value);
    }
    for (const value of [...other.transactions.values(), ...(other.transactionOverflow ? [other.transactionOverflow] : [])].filter(Boolean)) {
      add(this.transactionBucket(value.name, value.overflow), value);
    }
  }
  summary(seconds) {
    return {
      endpointResults: [...this.endpoints.values(), ...this.endpointOverflow.values()].filter(Boolean).map(value => ({
        source: value.source, method: value.method, name: value.name, overflow: Boolean(value.overflow),
        ...summary(value, seconds), dataReceivedBytes: value.bytes, statuses: Object.fromEntries(value.statuses),
      })),
      transactionResults: [...this.transactions.values(), ...(this.transactionOverflow ? [this.transactionOverflow] : [])].filter(Boolean).map(value => ({
        name: value.name, overflow: Boolean(value.overflow), ...summary(value, seconds), passed: value.count - value.failed,
        checks: { ...value.checks },
      })),
    };
  }
}
