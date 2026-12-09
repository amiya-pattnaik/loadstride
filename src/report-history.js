import { isDeepStrictEqual } from 'node:util';
import { comparisonHtml, escape } from './report.js';
import { compareSummaries } from './compare.js';

// Internal index data, omitted from the public JSON catalog.
export const summaryKey = Symbol('comparison summary');

function page(title, content) {
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title} · LoadStride</title><style>
:root{color-scheme:light dark;font:1rem/1.5 system-ui}main{max-width:64rem;margin:2rem auto;padding:0 1rem}
label{display:block;margin:1rem 0;overflow-wrap:anywhere}select,button{font:inherit;padding:.5rem;max-width:100%}
table{border-collapse:collapse;width:100%}td,th{text-align:left;padding:.6rem;border-bottom:1px solid GrayText}
section{overflow-x:auto}
.trend-filter{
  --filter-surface:#f5f7fc;
  --filter-border:#8291aa;
  --filter-action:#254fc0;
  --filter-hover:#1b3e9c;
  --filter-focus:#345ed4;
  display:grid;
  grid-template-columns:minmax(0,1fr) auto;
  align-items:end;
  gap:.75rem;
  max-width:36rem;
  margin:1.25rem 0;
}
.trend-filter label{display:grid;gap:.375rem;margin:0;font-size:.875rem;font-weight:600;min-width:0}
.trend-filter__select{position:relative;display:block}
.trend-filter__select::after{
  content:"";position:absolute;inset-inline-end:1rem;top:50%;width:.45rem;height:.45rem;
  border:solid currentColor;border-width:0 2px 2px 0;transform:translateY(-70%) rotate(45deg);pointer-events:none;
}
.trend-filter select,.trend-filter button{box-sizing:border-box;min-height:2.75rem;border-radius:.625rem;font-weight:600}
.trend-filter select{
  appearance:none;width:100%;padding:.625rem 2.5rem .625rem .875rem;
  border:1px solid var(--filter-border);background:var(--filter-surface);color:CanvasText;
  font-size:1rem;text-overflow:ellipsis;cursor:pointer;
}
.trend-filter button{
  padding:.625rem 1rem;border:1px solid transparent;background:var(--filter-action);color:#fff;cursor:pointer;
}
.trend-filter button:hover{background:var(--filter-hover)}
.trend-filter :is(select,button):focus-visible{outline:2px solid var(--filter-focus);outline-offset:3px}
@media(max-width:32rem){.trend-filter{grid-template-columns:minmax(0,1fr)}}
@media(prefers-color-scheme:dark){
  .trend-filter{--filter-surface:#202a3b;--filter-border:#65758c;--filter-action:#315ccc;--filter-hover:#254caf;--filter-focus:#aec6ff}
}
@media(forced-colors:active){
  .trend-filter select{appearance:auto}
  .trend-filter__select::after{display:none}
  .trend-filter button{border-color:ButtonText}
}
.trend-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,16rem),1fr));gap:1rem;margin:1.25rem 0}
.trend-grid figure{margin:0;padding:.85rem;border:1px solid color-mix(in srgb,currentColor 22%,transparent);border-radius:12px;background:color-mix(in srgb,Canvas 96%,currentColor)}
.trend-grid figcaption{font-weight:600}
.trend-value{display:block;margin:.15rem 0;font-size:1.65rem;line-height:1.25;font-variant-numeric:tabular-nums}
.trend-axis{stroke:GrayText;stroke-opacity:.6;fill:none}
.trend-legend{font-size:.875rem}
.trend-legend::before{content:"";display:inline-block;width:1.4em;margin-right:.45em;vertical-align:middle;border-top:2px dashed currentColor}
.trend-chart{display:block;width:100%;max-width:36rem;--series:#2364c4;--changed:#9b4c00}
.trend-chart text{fill:currentColor;font-size:12px}
.trend-chart .segment{stroke:var(--series);stroke-width:2}
.trend-chart .changed{stroke:var(--changed);stroke-dasharray:4 3}
.trend-chart circle{fill:var(--series);stroke:Canvas;stroke-width:1.5}
.trend-chart .workload-change circle{fill:Canvas;stroke:var(--changed);stroke-width:3}
.trend-chart .point-detail{visibility:hidden;pointer-events:none}
.trend-chart a:is(:hover,:focus) .point-detail{visibility:visible}
.trend-chart a:focus circle{stroke:currentColor;stroke-width:3}
@media(prefers-color-scheme:dark){.trend-chart{--series:#91b9ff;--changed:#ffc17a}}
</style><main><a href="/">Saved reports</a><h1>${title}</h1>${content}</main></html>`;
}

function label(row) {
  return [row.testName, row.environment, row.directory || '(root)', row.savedAt].filter(Boolean).join(' · ');
}

export function historyView(path, reports, params) {
  const runs = reports.filter(row => row[summaryKey]);
  if (path === '/compare') {
    if (params.has('baseline') || params.has('current')) {
      // Only select from summaries produced by the bounded catalog scan.
      const find = key => runs.find(row => row.json === params.get(key));
      const a = find('baseline'), b = find('current');
      if (!a || !b || a === b) return [400, page('Compare runs', 'Choose two distinct indexed runs.')];
      return [200, comparisonHtml(compareSummaries(a[summaryKey], b[summaryKey], label(a), label(b)), {
        baseline: a.html, current: b.html,
      })];
    }
    const from = params.get('from');
    const baselineIndex = from === null ? 1 : runs.findIndex(row => row.json === from);
    if (baselineIndex < 0) return [404, page('Compare runs', 'This run is no longer in the report index.')];
    const select = (key, title, preferred) => `<label>${title} <select required name="${key}">${runs.map((r, i) =>
      `<option value="${escape(r.json)}"${i === preferred ? ' selected' : ''}>${escape(label(r))}</option>`).join('')}</select></label>`;
    return [200, page('Compare runs', runs.length < 2 ? 'Save two run reports to compare them.' :
      `<form>${select('baseline', 'Baseline', baselineIndex)}${select('current', 'Current', baselineIndex === 0 ? 1 : 0)}<button>Compare</button></form>`)];
  }

  const groups = new Map();
  for (const row of runs) {
    if (!row.testName) continue;
    const key = JSON.stringify([row.testName, row.environment]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  if (!groups.size) return [200, page('Run trends', 'Save a run with --test-name to start a history. Use --environment to group runs by environment.')];
  const selected = params.get('group') ?? groups.keys().next().value;
  if (!groups.has(selected)) return [404, page('Run trends', 'This group has no indexed runs.')];
  const options = [...groups].map(([key, [r]]) =>
    `<option value="${escape(key)}"${key === selected ? ' selected' : ''}>${escape(r.testName)} · ${escape(r.environment || '(no environment)')}</option>`).join('');
  const history = groups.get(selected).slice(0, 10).reverse();
  const metrics = [[0, 'p95 latency (ms)', 'ms'], [2, 'Requests/sec', 'req/s'], [3, 'Failure rate (%)', '%']];
  const workloadChanged = history.map((row, i) => i > 0 &&
    !isDeepStrictEqual(history[i - 1][summaryKey].settings, row[summaryKey].settings));
  const charts = metrics.map(([index, name, unit]) => {
    const values = history.map(row => row[summaryKey].values[index]);
    const available = values.filter(value => value !== null);
    if (!available.length) return `<figure><figcaption>${name}</figcaption><p>No observations</p></figure>`;
    const latest = values.at(-1);
    const latestValue = latest === null ? 'n/a' : `${latest.toFixed(2)} ${unit}`;
    const max = Math.max(...available) || 1;
    const points = values.map((value, i) => value === null ? null : {
      x: values.length === 1 ? 236 : 66 + 350 * i / (values.length - 1),
      y: 110 - 60 * (value / max),
    });
    const segments = points.map((point, i) => {
      const previous = points[i - 1];
      if (!point || !previous) return '';
      return `<line class="segment${workloadChanged[i] ? ' changed' : ''}" x1="${previous.x}" y1="${previous.y}" x2="${point.x}" y2="${point.y}"/>`;
    }).join('');
    const markers = points.map((point, i) => {
      if (!point) return '';
      const detail = `${history[i].savedAt.replace('T', ' ').replace('Z', ' UTC')} · ${values[i]}`;
      const description = `${name} · ${detail}${workloadChanged[i] ? ' · Workload changed' : ''}`;
      return `<a href="${escape(history[i].html)}" aria-label="${escape(description)}"${workloadChanged[i] ? ' class="workload-change"' : ''}>
<title>${escape(description)}</title><circle cx="${point.x}" cy="${point.y}" r="5"/>
<g class="point-detail" aria-hidden="true"><rect x="0" y="0" width="430" height="30" fill="Canvas"/><text x="66" y="20">${escape(detail)}</text></g></a>`;
    }).join('');
    const scale = new Intl.NumberFormat('en', { notation: 'compact', maximumSignificantDigits: 4 });
    return `<figure><figcaption>${name}<strong class="trend-value" aria-label="Latest run: ${latestValue}">${latestValue}</strong></figcaption>
<svg class="trend-chart" viewBox="0 0 430 140" role="group" aria-label="${name} by run, oldest to newest">
<path class="trend-axis" d="M66 50V110H416 M66 50H416 M66 80H416"/>
<text x="58" y="54" text-anchor="end">${scale.format(max)}</text><text x="58" y="114" text-anchor="end">0</text>
<text x="66" y="134">${history.length === 1 ? 'Saved run' : 'Oldest run'}</text>
${history.length > 1 ? '<text x="416" y="134" text-anchor="end">Newest run</text>' : ''}
${segments}${markers}</svg></figure>`;
  }).join('');
  const rows = history.map((r, i) => {
    return `<tr><td><a href="${escape(r.html)}">${escape(r.savedAt)}</a></td><td>${escape(r.status)}</td>${metrics.map(([k]) =>
      `<td>${r[summaryKey].values[k]?.toFixed(2) ?? 'n/a'}</td>`).join('')}<td>${workloadChanged[i] ? 'Workload changed' : '—'}</td></tr>`;
  }).join('');
  return [200, page('Run trends', `<form class="trend-filter" action="/trends" method="get">
  <label>Test and environment<span class="trend-filter__select"><select name="group">${options}</select></span></label>
  <button type="submit">Show trends</button>
</form>
<p>Latest ${history.length} indexed runs by save time, oldest first. Hover over or focus a point for its saved time and value. Select a point or timestamp to open its report.</p><p class="trend-legend">Workload changed</p><div class="trend-grid">${charts}</div>
<section><table><thead><tr><th>Saved (UTC)</th><th>Result</th>${metrics.map(([, name]) => `<th>${name}</th>`).join('')}<th>Compared with previous run</th></tr></thead><tbody>${rows}</tbody></table></section>`)];
}
