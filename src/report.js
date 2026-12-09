import { thresholdLabel } from './scoped-thresholds.js';
export const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const number = (value, digits = 2) => Number.isFinite(value) ? value.toLocaleString('en-US', { maximumFractionDigits: digits }) : '—';
const pct = value => `${number(value * 100)}%`;

export function comparisonHtml({ lines, rows }, { baseline, current } = {}) {
  const [columns, ...metrics] = rows;
  const header = columns.map(label => `<th scope="col">${escape(label)}</th>`).join('');
  const body = metrics.map(([label, ...values]) =>
    `<tr><th scope="row">${escape(label)}</th>${values.map(value => `<td>${escape(value)}</td>`).join('')}</tr>`
  ).join('\n');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Report comparison · LoadStride</title>
<style>
:root { color-scheme: light dark; font: 100%/1.5 system-ui, sans-serif; }
main { max-width: 56rem; margin: 3rem auto; padding: 0 1rem; }
p { overflow-wrap: anywhere; margin: .4rem 0; }
section { margin-block: 2rem; overflow-x: auto; }
table { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums; }
td, th { text-align: right; padding: .6rem; border-bottom: 1px solid GrayText; white-space: nowrap; }
th:first-child { text-align: left; }
</style></head><body><main><h1>LoadStride report comparison</h1>
${baseline && current ? `<nav aria-label="Source reports"><a href="/">Saved reports</a> · <a href="${escape(baseline)}">Baseline report</a> · <a href="${escape(current)}">Current report</a></nav>` : ''}
${lines.map(line => `<p>${escape(line)}</p>`).join('\n')}
<section aria-label="Overall metrics"><table><thead><tr>${header}</tr></thead><tbody>${body}</tbody></table></section>
<p>Change is current minus baseline. Failure-rate changes use percentage points (pp).</p>
</main></body></html>\n`;
}

// Keep the standalone renderer as the single source of markup and styles.
export function htmlReportWithStylesheet(report, { stylesheet = 'report.html.css', ...options } = {}) {
  const html = htmlReport(report, options);
  const start = html.indexOf('<style>'), end = html.indexOf('</style>', start);
  if (start < 0 || end < 0) throw new Error('Report stylesheet is missing');
  return { css: html.slice(start + '<style>'.length, end),
    html: html.slice(0, start) + `<link rel="stylesheet" href="${escape(stylesheet)}">` + html.slice(end + '</style>'.length) };
}

export function htmlReport(report, { title = 'Load test', generatedAt = new Date().toISOString() } = {}) {
  const m = report.metrics;
  const browser = report.options.engine === 'browser';
  const latency = browser ? m.browser_req_duration : m.http_req_duration;
  const requests = browser ? m.browser_reqs : m.http_reqs;
  const failed = browser ? { count: m.browser_req_failed.passed, rate: m.browser_req_failed.rate } : m.http_req_failed;
  const received = browser ? m.browser_data_received.count : m.data_received.bytes;
  const card = (label, value, detail = '') => `<article class="card"><span class="label">${escape(label)}</span><strong>${escape(value)}</strong><span class="detail">${escape(detail)}</span></article>`;
  const entries = ['min', 'p(50)', 'p(95)', 'p(99)', 'max'].map(key => [key, latency[key]]);
  const maximum = Math.max(1, ...entries.map(([, value]) => value));
  const bars = entries.map(([label, value], i) => {
    const y = 22 + i * 48;
    const width = Math.max(0, value / maximum * 440);
    return `<text x="0" y="${y + 17}" class="axis">${escape(label)}</text><rect x="70" y="${y}" width="440" height="26" rx="5" fill="var(--track)"/><rect x="70" y="${y}" width="${width.toFixed(2)}" height="26" rx="5" fill="${i === 3 ? 'var(--accent)' : 'var(--blue)'}"/><text x="525" y="${y + 17}" class="axis">${number(value)} ms</text>`;
  }).join('');
  const thresholdRows = report.thresholds.map(t => `<tr><td>${escape(thresholdLabel(t))}</td><td><code>${escape(t.expression)}</code></td><td>${number(t.actual, 4)}${t.reason ? `<br><span class="note">${escape(t.reason)}</span>` : ''}</td><td><span class="badge ${t.passed ? 'pass' : 'fail'}">${t.passed ? 'PASS' : 'FAIL'}</span></td></tr>`).join('');
  const statusRows = Object.entries(report.statuses).sort(([a], [b]) => Number(a) - Number(b)).map(([status, count]) => `<tr><td>${status === '0' ? 'No HTTP status (transport error)' : escape(status)}</td><td>${number(count, 0)}</td><td>${pct(count / Math.max(1, m.http_reqs.count))}</td></tr>`).join('');
  const stages = report.options.stages;
  const arrival = report.options.executor.endsWith('arrival-rate');
  let stageChart = '';
  if (stages) {
    const initial = arrival ? report.options.startRate : report.options.startVUs;
    const total = stages.reduce((sum, s) => sum + s.duration, 0);
    const peak = Math.max(1, initial, ...stages.map(s => s.target));
    let elapsed = 0, previous = initial;
    const points = [`45,${200 - initial / peak * 160}`];
    const rows = stages.map((stage, i) => {
      const from = previous;
      elapsed += stage.duration;
      points.push(`${45 + elapsed / total * 550},${200 - stage.target / peak * 160}`);
      previous = stage.target;
      return `<tr><td>${i + 1}</td><td>${number(stage.duration / 1000)} s</td><td>${number(from, 0)} → ${number(stage.target, 0)}</td></tr>`;
    }).join('');
    stageChart = `<section class="panel"><h2>Configured load stages</h2><svg viewBox="0 0 640 250" role="img" aria-label="Configured target load across stages"><title>Configured target ${arrival ? 'iterations per second' : 'virtual users'}</title><line x1="45" y1="200" x2="595" y2="200" stroke="var(--line)"/><polyline points="${points.join(' ')}" fill="none" stroke="var(--accent)" stroke-width="3"/><text x="0" y="45" class="axis">${number(peak, 0)}</text><text x="15" y="205" class="axis">0</text><text x="45" y="230" class="axis">0 s</text><text x="550" y="230" class="axis">${number(total / 1000)} s</text></svg><table><thead><tr><th>Stage</th><th>Duration</th><th>Target ${arrival ? 'iterations / s' : 'VUs'}</th></tr></thead><tbody>${rows}</tbody></table><p class="note">Configured targets, not measured throughput or active-user history. Ramp-down allows in-flight iterations to finish.</p></section>`;
  }
  const concurrency = report.options.maxVUs ?? (stages ? Math.max(report.options.startVUs, ...stages.map(s => s.target)) : report.options.vus);
  const scheduler = report.scheduler;
  const customRows = Object.entries(m).filter(([, value]) => value.type).map(([name, value]) => {
    const observed = value.type !== 'counter' && value.count === 0;
    const result = observed ? 'No observations' : value.type === 'counter' ? `${number(value.count)} total · ${number(value.rate)}/s`
      : value.type === 'rate' ? `${pct(value.rate)} · ${number(value.passed, 0)}/${number(value.count, 0)} positive`
        : `avg ${number(value.avg)} ms · p95 ${number(value['p(95)'])} ms · p99 ${number(value['p(99)'])} ms`;
    return `<tr><td>${escape(name)}</td><td>${escape(value.type)}</td><td>${result}</td></tr>`;
  }).join('');
  const customPanel = customRows ? `<section class="panel"><h2>Custom metrics</h2><table><thead><tr><th>Name</th><th>Type</th><th>Result</th></tr></thead><tbody>${customRows}</tbody></table></section>` : '';
  const transactionNote = 'Inclusive wall-clock durations. Thrown errors and failed checks mark a transaction failed. Request statuses alone do not; assert the expected response. Nested transactions overlap and their counts/times must not be summed. Use scoped or aggregate thresholds, or let errors propagate, to enforce run-level requirements.';
  const breakdownPanel = (title, values, transaction = false) => {
    if (!values.length) return '';
    const rows = values.map(value => `<tr><td>${transaction ? '' : `<code>${escape(value.method)}</code> `}${escape(value.name)}${value.overflow ? ' · overflow' : ''}</td><td>${number(value.count, 0)}</td><td>${number(value.rate)}</td><td>${number(value.failed, 0)} (${pct(value.failureRate)})</td>${['avg', 'min', 'p(50)', 'p(95)', 'p(99)', 'max'].map(key => `<td>${number(value.duration[key])}</td>`).join('')}<td>${transaction ? `${number(value.checks.passed, 0)} / ${number(value.checks.failed, 0)}` : number(value.dataReceivedBytes, 0)}</td>${transaction ? '' : `<td>${Object.entries(value.statuses).map(([status, count]) => `${escape(status)}: ${number(count, 0)}`).join(' · ')}</td>`}</tr>`).join('');
    return `<section class="panel"><h2>${escape(title)}</h2><table><thead><tr><th>${transaction ? 'Transaction' : 'Endpoint'}</th><th>Count</th><th>Count / s</th><th>Failed</th><th>Avg ms</th><th>Min ms</th><th>Median ms</th><th>p95 ms</th><th>p99 ms</th><th>Max ms</th><th>${transaction ? 'Checks pass / fail' : 'Body bytes'}</th>${transaction ? '' : '<th>Statuses</th>'}</tr></thead><tbody>${rows}</tbody></table><p class="note">${transaction ? transactionNote : 'Method and initial URL origin/path, or an explicit HTTP request name. Query strings, fragments, and URL credentials are excluded from automatic names. Redirects are one logical HTTP helper request; browser network observations remain separate. HTTP body bytes are decoded; browser body bytes are encoded.'} Rates use this report’s elapsed load time including drain. At most 100 distinct ${transaction ? 'transaction names' : 'endpoint identities across HTTP and browser'} are retained; configured rule names reserve slots and additional labels are combined in overflow rows. Durations use bounded histograms.</p></section>`;
  };
  const breakdownPanels = ['http', 'browser'].map(source => breakdownPanel(source === 'http' ? 'HTTP endpoints' : 'Browser endpoints',
    (report.endpointResults ?? []).filter(value => value.source === source))).join('')
    + breakdownPanel('Transactions', report.transactionResults ?? [], true);
  const scenarioPanels = report.scenarios ? `<section><h2>Scenario results</h2>${report.scenarios.map(child => {
    const rendered = htmlReport(child, { title: child.name, generatedAt });
    const content = rendered.slice(rendered.indexOf('<body><main>') + '<body><main>'.length, rendered.lastIndexOf('</main>'));
    return `<details class="panel"><summary>${escape(child.name)} · ${child.interrupted ? 'INTERRUPTED' : child.passed ? 'PASS' : 'FAIL'} · ${number(child.metrics.http_reqs.count, 0)} requests · start +${number(child.startTime)}s</summary>${content}</details>`;
  }).join('')}</section>` : '';

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>LoadStride · ${escape(title)}</title>
<style>
:root{color-scheme:light;--bg:#f3f5f8;--ink:#152437;--muted:#58677b;--panel:#fff;--line:#dce3ec;--track:#e9eef5;--blue:#7592cf;--accent:#4265eb;--good:#0d6847;--bad:#ae2534}*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.6 system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}main{max-width:1180px;margin:auto;padding:42px 24px 56px}header{display:flex;justify-content:space-between;gap:24px;align-items:center;margin-bottom:30px}.brand{font-size:20px;font-weight:800;color:var(--accent);letter-spacing:-1px}h1{font-size:34px;line-height:1.2;margin:8px 0}h2{font-size:18px;margin:0 0 14px}p{margin:8px 0;color:var(--muted)}.badge{display:inline-block;border-radius:8px;padding:4px 10px;font-size:12px;font-weight:800}.pass{background:#def5e9;color:var(--good)}.fail{background:#ffe5e8;color:var(--bad)}header .badge{font-size:16px;padding:10px 18px}.cards{display:grid;grid-template-columns:repeat(4,1fr);gap:16px;margin-bottom:22px}.card,.panel{background:var(--panel);border:1px solid var(--line);border-radius:14px;padding:22px}.card{display:flex;flex-direction:column;gap:5px}.label,.detail{color:var(--muted);font-size:13px}.card strong{font-size:29px;letter-spacing:-1px}.grid{display:grid;grid-template-columns:1.2fr 1fr;gap:22px}.panel{margin-bottom:22px;overflow:auto}.note{font-size:12px}svg{display:block;width:100%;height:auto}.axis{fill:var(--muted);font-size:13px;font-family:system-ui}table{width:100%;border-collapse:collapse;text-align:left;font-size:13px}th{color:var(--muted);font-weight:600}td,th{padding:12px 8px;border-bottom:1px solid var(--line)}td:first-child,th:first-child{padding-left:0}tbody tr:last-child td{border:0}code{font-size:12px}dl{display:grid;grid-template-columns:1fr auto;gap:10px;font-size:13px}dt{color:var(--muted)}dd{margin:0;font-weight:600}ul{padding-left:20px}li{overflow-wrap:anywhere}summary{cursor:pointer;font-weight:700;padding:8px 0}details>header{margin-top:24px}footer{color:var(--muted);font-size:12px}.meta{overflow-wrap:anywhere}@media(max-width:800px){.cards{grid-template-columns:repeat(2,1fr)}.grid{grid-template-columns:1fr}h1{font-size:28px}}@media(max-width:450px){main{padding:24px 14px}.cards{grid-template-columns:1fr}.card strong{font-size:26px}}@media(prefers-color-scheme:dark){:root{color-scheme:dark;--bg:#101720;--ink:#e4ebf6;--muted:#a1aec0;--panel:#182230;--line:#2d3b4e;--track:#27354a;--blue:#7592cf;--accent:#91a7ff}}@media print{body{background:white}.panel,.card{break-inside:avoid}main{padding:0}.grid{display:block}}
</style></head><body><main>
<header><div><div class="brand">LoadStride / performance report</div><h1>${escape(title)}</h1>${report.labels ? `<p class="meta">${[report.labels.testName, report.labels.environment].filter(Boolean).map(escape).join(' · ')}</p>` : ''}<p class="meta">${escape(generatedAt)} · ${number(report.duration)} seconds · ${escape(report.options.executor)}</p></div><span class="badge ${report.passed ? 'pass' : 'fail'}">${report.interrupted ? 'INTERRUPTED' : report.passed ? 'PASS' : 'FAIL'}</span></header>
<section class="cards" aria-label="Run summary">
${card(browser ? 'Browser requests' : 'Total requests', number(requests.count, 0), `${number(requests.rate)} requests / second`)}
${card('p99 latency', `${number(latency['p(99)'])} ms`, `${number(latency.count, 0)} measured requests`)}
${card('Failed requests', pct(failed.rate), `${number(failed.count, 0)} request failures`)}
${card('Dropped iterations', number(m.dropped_iterations.count, 0), scheduler ? `${number(scheduler.droppedByReason.capacity, 0)} capacity · ${number(scheduler.droppedByReason.scheduler, 0)} scheduler` : report.scenarios ? 'Across all scenarios' : stages ? 'Ramping-user mode' : 'Fixed-user mode')}
</section><div class="grid"><section class="panel"><h2>Request latency</h2>${latency.count ? `<svg viewBox="0 0 640 275" role="img" aria-label="Request latency percentiles in milliseconds"><title>Request latency percentiles</title>${bars}</svg>` : '<p>No request latency observations.</p>'}<p class="note">Aggregate histogram values in milliseconds. Includes failed requests; dropped iterations have no latency sample. This chart is not a time series.</p></section>
<section class="panel"><h2>Workload &amp; generator</h2><dl>
${browser ? `<dt>Browser</dt><dd>${escape(report.options.browser.type)} · ${report.options.browser.headless ? 'headless' : 'headed'}</dd><dt>Browser context</dt><dd>Per ${escape(report.options.browser.session)}</dd><dt>Measurement scope</dt><dd>Browser network requests and encoded response body bytes. Navigation duration is the document request; DOMContentLoaded is a separate page timing. Generator CPU/loop metrics describe Node.js only; browser process resources are not measured.</dd>` : ''}
${arrival ? `<dt>Scheduling</dt><dd>${escape(report.options.scheduling ?? 'timer')}</dd>` : ''}
<dt>Concurrency cap</dt><dd>${number(concurrency, 0)} VUs</dd>
<dt>${arrival ? 'Target arrival rate' : 'Load model'}</dt><dd>${scheduler ? (stages ? 'Ramping (see stages)' : `${number(report.options.rate, 0)} iterations / s`) : (report.scenarios ? 'Multiple scenarios' : stages ? 'Ramping VUs' : 'Fixed users')}</dd>
<dt>Iterations started / completed</dt><dd>${number(m.iterations_started.count, 0)} / ${number(m.iterations.count, 0)}</dd>
<dt>Iteration errors</dt><dd>${number(m.iteration_errors.count, 0)}</dd>
<dt>Checks passed / failed</dt><dd>${number(m.checks.passed, 0)} / ${number(m.checks.failed, 0)}</dd>
<dt>Response payload received</dt><dd>${number(received / 1024)} KiB${browser ? ' encoded' : ''}</dd>
<dt>Event loop utilization</dt><dd>${pct(report.generator.eventLoopUtilization)}</dd>
<dt>p99 event loop delay</dt><dd>${number(report.generator.eventLoopDelayP99)} ms</dd>
${scheduler ? `<dt>Slots considered / planned</dt><dd>${number(scheduler.consideredIterations, 0)} / ${number(scheduler.plannedIterations, 0)}</dd><dt>Peak active VUs</dt><dd>${number(scheduler.peakVUs, 0)}</dd><dt>p99 scheduling delay</dt><dd>${number(m.scheduling_delay['p(99)'])} ms</dd>` : ''}
</dl><p class="note">Throughput uses elapsed load time, including drain. Generator utilization is not target-server CPU usage. Scenario diagnostics share one process and their measurement windows can overlap.</p></section></div>
${breakdownPanels}${scenarioPanels}${customPanel}${stageChart}<section class="panel"><h2>Threshold results</h2>${thresholdRows ? `<table><thead><tr><th>Metric</th><th>Requirement</th><th>Actual</th><th>Result</th></tr></thead><tbody>${thresholdRows}</tbody></table>` : '<p>No thresholds configured. Request failures, check failures, and drops alone do not fail this run.</p>'}</section>
<div class="grid"><section class="panel"><h2>HTTP status codes</h2>${statusRows ? `<table><thead><tr><th>Status</th><th>Requests</th><th>Share</th></tr></thead><tbody>${statusRows}</tbody></table>` : '<p>No requests recorded.</p>'}</section><section class="panel"><h2>Error samples</h2>${report.errors.length ? `<ul>${report.errors.map(error => `<li>${escape(error)}</li>`).join('')}</ul>` : '<p>No error samples recorded.</p>'}<p class="note">Up to ten error messages retained. HTTP error statuses may have no transport error message.</p></section></div>
<footer>Generated locally by LoadStride. Self-contained report · No external assets · Histogram percentiles are approximate.</footer>
</main></body></html>`;
}
