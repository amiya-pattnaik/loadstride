import { readFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';

const workloadKeys = ['engine', 'executor', 'vus', 'maxVUs', 'rate', 'startVUs', 'startRate',
  'duration', 'iterations', 'stages', 'scheduling', 'startTime', 'timeout', 'gracefulStop', 'browser'];

function settings(options) {
  const result = Object.fromEntries(workloadKeys.filter(key => options[key] !== undefined).map(key => [key, options[key]]));
  result.engine ??= 'http';
  if (options.scenarios) {
    result.scenarios = Object.fromEntries(Object.entries(options.scenarios).map(([name, child]) => [name, settings(child)]));
  }
  return result;
}

export function comparisonSummary(report) {
  const prefix = report.options?.engine === 'browser' ? 'browser' : 'http';
  const requests = report.metrics?.[prefix + '_reqs'];
  const failures = report.metrics?.[prefix + '_req_failed'];
  const latency = report.metrics?.[prefix + '_req_duration'];
  if (!requests || !failures || !latency || !report.options?.executor ||
      !Number.isSafeInteger(requests.count) || requests.count < 0 ||
      !Number.isFinite(requests.rate) || requests.rate < 0 ||
      !Number.isFinite(failures.rate) || failures.rate < 0 || failures.rate > 1) {
    throw new Error('expected a LoadStride run report with request metrics');
  }
  const percentiles = ['p(95)', 'p(99)'].map(key => {
    if (!requests.count || latency.count === 0) return null;
    if (!Number.isFinite(latency[key]) || latency[key] < 0) throw new Error('invalid latency percentile');
    return latency[key];
  });
  return { settings: settings(report.options), interrupted: report.interrupted,
    values: [...percentiles, requests.rate, requests.count ? failures.rate * 100 : null] };
}

async function loadReport(file) {
  try {
    return comparisonSummary(JSON.parse(await readFile(file, 'utf8')));
  } catch (error) {
    throw new Error(`Cannot compare ${file}: ${error.message}`);
  }
}

export async function loadComparison(baselineFile, currentFile) {
  const [baseline, current] = await Promise.all([loadReport(baselineFile), loadReport(currentFile)]);
  return compareSummaries(baseline, current, baselineFile, currentFile);
}

export function compareSummaries(baseline, current, baselineFile, currentFile) {
  const lines = [`Baseline: ${baselineFile}`, `Current:  ${currentFile}`];
  for (const key of new Set([...Object.keys(baseline.settings), ...Object.keys(current.settings)])) {
    const before = baseline.settings[key], after = current.settings[key];
    if (!isDeepStrictEqual(before, after)) {
      lines.push(`Workload differs: ${key}: ${JSON.stringify(before) ?? 'unset'} -> ${JSON.stringify(after) ?? 'unset'}`);
    }
  }
  if (baseline.interrupted || current.interrupted) lines.push('Warning: comparison includes an interrupted run.');
  const rows = [['Metric', 'Baseline', 'Current', 'Change']];
  const metrics = [['p95 latency', 'ms'], ['p99 latency', 'ms'], ['Request rate', 'req/s'], ['Failure rate', '%']];
  for (const [i, [label, unit]] of metrics.entries()) {
    const before = baseline.values[i], after = current.values[i];
    const format = value => value === null ? 'n/a' : `${value.toFixed(2)} ${unit}`;
    let change = 'n/a';
    if (before !== null && after !== null) {
      const delta = after - before;
      change = `${delta > 0 ? '+' : ''}${delta.toFixed(2)} ${unit === '%' ? 'pp' : unit}`;
    }
    rows.push([label, format(before), format(after), change]);
  }
  return { lines, rows };
}

export function comparisonText({ lines, rows }) {
  const widths = rows[0].map((_, i) => Math.max(...rows.map(row => row[i].length)));
  return [...lines, '', ...rows.map(row => row.map((cell, i) => i ? cell.padStart(widths[i]) : cell.padEnd(widths[i])).join('  '))].join('\n');
}
