import { createHistogram } from 'node:perf_hooks';

export const builtinNames = new Set(['http_reqs', 'http_req_failed', 'http_req_duration', 'iteration_duration',
  'scheduling_delay', 'iterations_started', 'dropped_iterations', 'iterations', 'iteration_errors', 'checks', 'data_received']);
export function metricDefinitions(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length > 100) throw new Error('customMetrics must declare at most 100 metrics');
  const definitions = Object.create(null);
  for (const [name, type] of Object.entries(input)) {
    if (!/^[a-z][a-z0-9_]{0,63}$/.test(name) || builtinNames.has(name)) throw new Error(`Invalid or reserved custom metric name: ${name}`);
    if (!['counter', 'rate', 'trend'].includes(type)) throw new Error(`Unknown custom metric type for ${name}`);
    definitions[name] = type;
  }
  return definitions;
}

export class CustomMetrics {
  constructor(definitions = {}) {
    this.definitions = metricDefinitions(definitions);
    this.values = new Map();
    this.api = Object.create(null);
    for (const [name, type] of Object.entries(this.definitions)) {
      const value = { type, count: 0, passed: 0, histogram: type === 'trend' ? createHistogram() : null };
      this.values.set(name, value);
      this.api[name] = Object.freeze({ add: sample => {
        if (type === 'rate') {
          if (typeof sample !== 'boolean') throw new Error(`${name}.add expects a boolean`);
          value.count++; if (sample) value.passed++;
        } else {
          if (!Number.isFinite(sample) || sample < 0 || (type === 'trend' && sample > Number.MAX_SAFE_INTEGER / 1e6)) throw new Error(`${name}.add expects a finite nonnegative value within the supported range`);
          if (type === 'counter') {
            if (!Number.isSafeInteger(value.count + sample)) throw new Error(`${name} counter requires safe integer increments`);
            value.count += sample;
          } else { value.histogram.record(Math.max(1, Math.round(sample * 1e6))); value.count++; }
        }
      } });
    }
    Object.freeze(this.api);
  }
  merge(other) {
    for (const [name, source] of other.values) {
      const destination = this.values.get(name);
      if (!destination || destination.type !== source.type) throw new Error(`Incompatible custom metric: ${name}`);
      if (!Number.isSafeInteger(destination.count + source.count)) throw new Error(`Merged custom metric exceeds safe count range: ${name}`);
      destination.count += source.count;
      destination.passed += source.passed;
      if (source.histogram) destination.histogram.add(source.histogram);
    }
  }
  summary(seconds) {
    return Object.fromEntries([...this.values].map(([name, value]) => [name,
      value.type === 'counter' ? { type: value.type, count: value.count, rate: value.count / seconds }
        : value.type === 'rate' ? { type: value.type, count: value.count, passed: value.passed, failed: value.count - value.passed,
          rate: value.count ? value.passed / value.count : 0 }
          : { type: value.type, ...histogramSummary(value.histogram) }]));
  }
}
export function histogramSummary(histogram) {
  const count = histogram.count;
  return { count, min: count ? histogram.min / 1e6 : 0,
    avg: count ? histogram.mean / 1e6 : 0, max: count ? histogram.max / 1e6 : 0,
    'p(50)': count ? histogram.percentile(50) / 1e6 : 0,
    'p(95)': count ? histogram.percentile(95) / 1e6 : 0,
    'p(99)': count ? histogram.percentile(99) / 1e6 : 0 };
}
