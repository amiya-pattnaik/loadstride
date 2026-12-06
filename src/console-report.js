import { browserMetrics } from './browser.js';
import { thresholdLabel } from './scoped-thresholds.js';
const clean = value => String(value).replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ');
const number = value => Number.isFinite(value) ? value.toFixed(2) : '-';
const bytes = value => {
  if (value < 1024) return `${number(value)} B`;
  if (value < 1048576) return `${number(value / 1024)} KiB`;
  return `${number(value / 1048576)} MiB`;
};

export function consoleReport(report, { stream = process.stdout, statusLabel } = {}) {
  const color = stream.isTTY && process.env.NO_COLOR === undefined && process.env.TERM !== 'dumb';
  const paint = (value, code = 96) => color ? `\u001b[${code}m${value}\u001b[0m` : value;
  const m = report.metrics;
  const options = report.options;
  const maximum = options.maxVUs ?? (options.stages ? Math.max(options.startVUs, ...options.stages.map(s => s.target)) : options.vus);
  const row = (name, value) => `  ${name}${'.'.repeat(Math.max(2, 30 - name.length))}: ${paint(value)}`;
  const trend = value => value.count ? ['avg', 'min', 'p(50)', 'max', 'p(95)', 'p(99)'].map(key => `${key === 'p(50)' ? 'med' : key}=${number(value[key])}ms`).join('  ') : 'no observations';
  const rate = value => `${value.count}  ${number(value.rate)}/s`;
  const status = statusLabel === undefined ? report.interrupted ? 'INTERRUPTED' : report.passed ? 'PASS' : 'FAIL' : clean(statusLabel);
  const width = Math.max(8, Math.min(40, (stream.columns ?? 100) - 35));
  const percent = report.scenarios && options.duration === undefined ? report.scenarios.reduce((sum, r) => sum + (r.interrupted ? Math.min(1, r.metrics.iterations_started.count / (r.options.iterations ?? Infinity)) : 1), 0) / report.scenarios.length : options.duration !== undefined ? Math.min(1, report.duration * 1000 / options.duration)
    : Math.min(1, m.iterations_started.count / options.iterations);
  const filled = Math.floor(percent * width);
  const progress = '='.repeat(filled) + '-'.repeat(width - filled);
  const lines = ['', `  ${report.interrupted ? 'interrupted' : 'done'} [${progress}] ${number(report.duration)}s`,
    `  ${paint(status, report.passed ? 92 : 91)} · ${options.executor}`, ''];
  for (const check of report.checkResults ?? []) {
    lines.push(`  ${paint(check.failed ? '✗' : '✓', check.failed ? 91 : 92)} ${clean(check.name)}  ${paint(`${check.passed} passed, ${check.failed} failed`, check.failed ? 91 : 92)}`);
  }
  if (report.checkResults?.length) lines.push('');
  lines.push(row('checks', m.checks.passed + m.checks.failed ? `${number(m.checks.rate * 100)}%  ✓ ${m.checks.passed}  ✗ ${m.checks.failed}` : 'no observations'),
    ...(options.engine !== 'browser' || m.http_reqs.count ? [
    row('data_received', `${bytes(m.data_received.bytes)}  ${bytes(m.data_received.rate)}/s`),
    row('http_req_duration', trend(m.http_req_duration)),
    row('http_req_failed', `${number(m.http_req_failed.rate * 100)}%  ${m.http_req_failed.count} failed / ${m.http_reqs.count} requests`),
    row('http_reqs', rate(m.http_reqs))] : []),
    row('iteration_duration', trend(m.iteration_duration)),
    row('iterations', rate(m.iterations)),
    row('iterations_started', rate(m.iterations_started)),
    row('iteration_errors', String(m.iteration_errors.count)),
    row('vus', `peak=${report.peakVUs}`), row('vus_max', `${maximum} configured`));
  if (report.scheduler) {
    lines.push(row('scheduling', clean(options.scheduling ?? 'timer')));
    lines.push(row('dropped_iterations', `${rate(m.dropped_iterations)}  capacity=${report.scheduler.droppedByReason.capacity}  scheduler=${report.scheduler.droppedByReason.scheduler}`),
      row('scheduling_delay', trend(m.scheduling_delay)),
      `\n  Arrival rate: ${options.stages ? 'ramping' : options.rate + ' iterations/s'} · planned=${report.scheduler.plannedIterations} · considered=${report.scheduler.consideredIterations}`);
  }
  if (report.scenarios) lines.push(row('dropped_iterations', rate(m.dropped_iterations)));
  if (options.engine === 'browser') lines.push('', '  Browser network and page metrics',
    row('browser_reqs', rate(m.browser_reqs)),
    row('browser_req_failed', `${number(m.browser_req_failed.rate * 100)}%  ${m.browser_req_failed.passed} failed`),
    row('browser_req_duration', trend(m.browser_req_duration)),
    row('browser_data_received', `${bytes(m.browser_data_received.count)} encoded body bytes`),
    row('browser_page_errors', String(m.browser_page_errors.count)),
    row('browser_navigation_duration', trend(m.browser_navigation_duration)),
    row('browser_dom_content_loaded', trend(m.browser_dom_content_loaded)),
    '  Navigation duration measures the document request; DOMContentLoaded is a separate page timing.',
    '  Generator diagnostics below measure Node.js, excluding browser process CPU/memory.');
  lines.push('', row('event_loop_utilization', `${number(report.generator.eventLoopUtilization * 100)}%`),
    row('event_loop_delay', `p(99)=${number(report.generator.eventLoopDelayP99)}ms`));
  const custom = Object.entries(m).filter(([name, value]) => value.type && !(options.engine === 'browser' && Object.hasOwn(browserMetrics, name)));
  if (custom.length) {
    lines.push('\n  Custom metrics');
    for (const [name, value] of custom) lines.push(row(name, value.type === 'trend' ? trend(value)
      : value.type === 'rate' ? (value.count ? `${number(value.rate * 100)}%  ${value.passed}/${value.count} positive` : 'no observations') : rate(value)));
  }
  for (const source of ['http', 'browser']) {
    const endpoints = (report.endpointResults ?? []).filter(value => value.source === source);
    if (!endpoints.length) continue;
    lines.push(`\n  ${source === 'http' ? 'HTTP' : 'Browser'} endpoints`);
    for (const value of endpoints) {
      lines.push(`  ${clean(value.method)} ${clean(value.name)}`,
        `    ${value.count} requests  ${number(value.rate)}/s  ${value.failed} failed (${number(value.failureRate * 100)}%)  ${bytes(value.dataReceivedBytes)}`,
        `    ${trend(value.duration)}`);
    }
    lines.push('  Automatic names exclude URL queries/fragments; overflow rows combine additional endpoints.');
  }
  if (report.transactionResults?.length) {
    lines.push('\n  Transactions');
    for (const value of report.transactionResults) lines.push(`  ${clean(value.name)}`,
      `    ${value.count} calls  ${number(value.rate)}/s  ${value.failed} failed (${number(value.failureRate * 100)}%)  checks: ${value.checks.passed} passed / ${value.checks.failed} failed`,
      `    ${trend(value.duration)}`);
    lines.push('  Inclusive elapsed time; failures mean thrown errors or failed checks. Scoped thresholds can enforce step-level limits.');
  }
  if (report.thresholds.length) {
    lines.push('\n  Thresholds');
    for (const t of report.thresholds) lines.push(`  ${paint(t.passed ? '✓' : '✗', t.passed ? 92 : 91)} ${clean(thresholdLabel(t))}: ${clean(t.expression)} (actual ${number(t.actual)})${t.reason ? ` · ${clean(t.reason)}` : ''}`);
  }
  if (report.errors.length) {
    lines.push('\n  Error samples');
    for (const error of report.errors) lines.push(`  ${paint(clean(error), 91)}`);
  }
  if (report.scenarios) for (const child of report.scenarios) lines.push(`\n  Scenario: ${clean(child.name)}`, consoleReport(child, { stream }));
  return lines.join('\n') + '\n';
}
