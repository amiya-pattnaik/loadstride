import { brandedHeader } from '../src/banner.js';
import { consoleReport } from '../src/console-report.js';

function presentation(stream) {
  const color = stream.isTTY && process.env.NO_COLOR === undefined && process.env.TERM !== 'dumb';
  const clean = value => String(value).replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ');
  const paint = (value, code = 96) => color ? `\u001b[${code}m${clean(value)}\u001b[0m` : clean(value);
  const row = (name, value) => `  ${name}${'.'.repeat(Math.max(2, 30 - name.length))}: ${paint(value)}`;
  return { paint, row };
}

export function benchmarkBanner(kind, fixtures, out, { stream = process.stdout } = {}) {
  const { paint } = presentation(stream);
  return [brandedHeader(`${kind} benchmark`, { stream }),
    `  execution: ${paint('local · separate target and generator processes')}`,
    `     script: ${paint('benchmarks/run.js')}`,
    `  benchmark: ${paint(kind)}`,
    ...(kind === 'capacity' ? [` scheduling: ${paint(fixtures[0].scheduling ?? 'timer')}`] : []),
    `       runs: ${paint(fixtures.length)}`,
    `     warmup: ${paint('20 requests per run (excluded)')}`,
    `     output: ${paint(`${out}/report.json | ${out}/report.html`)}`, '',
    kind === 'capacity' ? `      rates: ${paint([...new Set(fixtures.map(f => f.rate))].join(', ') + ' iterations/s')}`
      : `   fixtures: ${paint(fixtures.map(f => f.name).join(', '))}`,
    kind === 'capacity' ? `   duration: ${paint(`${fixtures[0].durationMs / 1000}s per run | ${fixtures[0].maxVUs} max VUs`)}`
      : ` iterations: ${paint(fixtures.map(f => f.iterations).join(', ') + ' across fixtures')}`, ''].join('\n');
}

export function benchmarkRunReport(record, kind, { stream = process.stdout } = {}) {
  const { paint, row } = presentation(stream);
  const assessment = record.assessment;
  const passed = kind === 'accuracy' ? assessment.passed : assessment.accounting.passed;
  const label = `${kind === 'accuracy' ? 'ACCURACY' : 'ACCOUNTING'} ${passed ? 'PASS' : 'FAIL'}`;
  const report = consoleReport({ ...record.generator.report, passed }, { stream, statusLabel: label });
  const lines = [report, '  Benchmark checks'];
  if (kind === 'capacity') lines.push(`  ${paint(assessment.sustainable ? '✓ WITHIN CRITERIA' : '! LIMIT OBSERVED', assessment.sustainable ? 92 : 93)}`,
    row('delivered_iterations', `${(assessment.deliveredFraction * 100).toFixed(2)}%`));
  for (const [name, ok] of Object.entries(assessment.checks)) {
    const tone = ok ? 92 : kind === 'capacity' && name !== 'accurateAccounting' ? 93 : 91;
    lines.push(`  ${paint(ok ? '✓' : '✗', tone)} ${paint(name, tone)}`);
  }
  if (kind === 'accuracy' && record.config.failureEvery) lines.push(row('expected_http_failures', Math.floor(record.config.iterations / record.config.failureEvery)));
  lines.push('', row('generator_cpu', `${record.generator.resources.cpuPercentOfOneCore.toFixed(2)}% of one core`),
    row('generator_peak_rss', `${(record.generator.resources.sampledPeakRss / 1048576).toFixed(2)} MiB sampled`),
    row('target_loop_utilization', `${(record.target.eventLoopUtilization * 100).toFixed(2)}%`),
    row('target_event_loop_delay', `p(99)=${record.target.eventLoopDelayP99.toFixed(2)}ms`), '');
  return lines.join('\n');
}

export function benchmarkSummary(suite, out, { stream = process.stdout } = {}) {
  const { paint, row } = presentation(stream);
  const label = `${suite.kind === 'capacity' ? 'ACCOUNTING' : 'ACCURACY'} ${suite.passed ? 'PASS' : 'FAIL'}`;
  const lines = ['', `  ${paint(label, suite.passed ? 92 : 91)} · ${suite.kind} benchmark`, '',
    row('benchmark_runs', suite.results.length)];
  if (suite.kind === 'capacity') {
    lines.push(row('highest_rate_within_criteria', `${suite.summary.highestObservedSustainableRate} iterations/s`), '', '  Capacity by requested rate');
    for (const entry of suite.summary.rows) lines.push(row(`${entry.rate} iterations/s`, `${entry.sustainable ? 'WITHIN CRITERIA' : 'LIMIT OBSERVED'} | median ${entry.medianRequestsPerSecond.toFixed(2)} req/s | delivery min ${(entry.minimumDeliveredFraction * 100).toFixed(2)}% | drops max ${entry.maximumDropCount}`));
    lines.push('  Criteria apply to this host and workload; expected capacity limits do not fail accounting.');
  }
  lines.push('', `  JSON report: ${paint(`${out}/report.json`)}`, `  HTML report: ${paint(`${out}/report.html`)}`, '');
  return lines.join('\n');
}
