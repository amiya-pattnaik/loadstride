import { createServer } from 'node:http';
import { open, readdir, realpath, lstat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { resolve, join, relative, sep, isAbsolute } from 'node:path';
import { historyView, summaryKey } from './report-history.js';
import { comparisonSummary } from './compare.js';
import { pipeline } from 'node:stream/promises';

const maxDirectories = 5000, maxReports = 1000, maxDepth = 10, maxJsonBytes = 20 * 1024 * 1024;
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const number = value => Number.isFinite(value) ? value.toLocaleString('en-US', { maximumFractionDigits: 2 }) : '—';
const inside = (root, path) => { const rel = relative(root, path); return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep); };
const reportUrl = (directory, file) => '/reports/' + [...directory.split('/').filter(Boolean), file].map(encodeURIComponent).join('/');

async function regularFile(root, parts) {
  let path = root;
  for (const [i, part] of parts.entries()) {
    path = join(path, part);
    const stat = await lstat(path);
    if (stat.isSymbolicLink() || (i < parts.length - 1 ? !stat.isDirectory() : !stat.isFile())) throw new Error('Not a regular report file');
  }
  if (!inside(root, await realpath(path))) throw new Error('Outside report root');
  return open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
}

async function inspectReport(root, parts) {
  let json, html;
  try {
    json = await regularFile(root, [...parts, 'report.json']);
    const stat = await json.stat();
    if (stat.size > maxJsonBytes) return undefined;
    // Read a bounded amount even if a concurrent writer grows the file.
    const buffer = Buffer.alloc(stat.size + 1);
    let bytesRead = 0;
    while (bytesRead < buffer.length) {
      const chunk = await json.read(buffer, bytesRead, buffer.length - bytesRead, bytesRead);
      if (!chunk.bytesRead) break;
      bytesRead += chunk.bytesRead;
    }
    if (bytesRead > stat.size) return undefined;
    const report = JSON.parse(buffer.subarray(0, bytesRead).toString('utf8'));
    if (!report || report.version !== 1 || typeof report.passed !== 'boolean') return undefined;
    const benchmark = ['accuracy', 'capacity'].includes(report.kind) && Array.isArray(report.results);
    if (!benchmark && (!report.options || !report.metrics?.http_reqs)) return undefined;
    html = await regularFile(root, [...parts, 'report.html']);
    const htmlStat = await html.stat();
    if (!htmlStat.size) return undefined;
    const tail = Buffer.alloc(Math.min(256, htmlStat.size));
    await html.read(tail, 0, tail.length, htmlStat.size - tail.length);
    if (!tail.toString('utf8').includes('</html>')) return undefined;
    const directory = parts.join('/');
    const capacity = benchmark && report.kind === 'capacity';
    let summary;
    if (!benchmark) {
      try { summary = comparisonSummary(report); } catch { /* Keep partial legacy metrics browsable. */ }
    }
    const label = value => typeof value === 'string' ? value.trim().slice(0, 120) : '';
    return { [summaryKey]: summary, testName: label(report.labels?.testName), environment: label(report.labels?.environment),
      directory, savedAt: stat.mtime.toISOString(),
      workload: benchmark ? `${report.kind} benchmark` : `${report.options.engine === 'browser' ? 'Browser' : 'HTTP'} · ${report.options.executor}`,
      vus: benchmark ? null : report.options.maxVUs ?? (report.options.stages ? Math.max(report.options.startVUs ?? 0, ...report.options.stages.map(s => s.target)) : report.options.vus),
      duration: benchmark ? report.results.reduce((sum, row) => sum + (row.generator?.report?.duration ?? 0), 0) : report.duration,
      requests: benchmark ? report.results.reduce((sum, row) => sum + (row.generator?.report?.metrics?.http_reqs?.count ?? 0), 0)
        : report.options.engine === 'browser' ? report.metrics.browser_reqs?.count : report.metrics.http_reqs.count,
      passed: report.passed, interrupted: Boolean(report.interrupted),
      status: report.interrupted ? 'INTERRUPTED' : capacity ? (report.passed ? 'ACCOUNTING PASS' : 'ACCOUNTING FAIL') : report.passed ? 'PASS' : 'FAIL',
      html: reportUrl(directory, 'report.html'), json: reportUrl(directory, 'report.json') };
  } catch { return undefined; }
  finally { await json?.close(); await html?.close(); }
}

async function catalog(root) {
  const queue = [{ parts: [], depth: 0 }], reports = [];
  let visited = 0, limited = false;
  while (visited < queue.length && visited < maxDirectories) {
    const { parts, depth } = queue[visited++];
    const report = await inspectReport(root, parts);
    if (report) reports.push(report);
    let children;
    try { children = await readdir(join(root, ...parts), { withFileTypes: true }); } catch { continue; }
    for (const child of children) {
      if (!child.isDirectory() || child.isSymbolicLink() || child.name.startsWith('.')) continue;
      if (depth >= maxDepth || queue.length >= maxDirectories) { limited = true; continue; }
      queue.push({ parts: [...parts, child.name], depth: depth + 1 });
    }
  }
  reports.sort((a, b) => b.savedAt.localeCompare(a.savedAt) || a.directory.localeCompare(b.directory));
  return { reports: reports.slice(0, maxReports), limited: limited || reports.length > maxReports, scannedDirectories: visited };
}

function indexHtml(snapshot, params) {
  const query = (params.get('q') ?? '').slice(0, 200);
  const candidate = params.get('date') ?? '';
  const date = /^\d{4}-\d{2}-\d{2}$/.test(candidate) && Number.isFinite(Date.parse(candidate)) &&
    new Date(candidate).toISOString().slice(0, 10) === candidate ? candidate : '';
  const reports = snapshot.reports.filter(row => `${row.directory} ${row.testName} ${row.environment} ${row.workload} ${row.status}`.toLowerCase().includes(query.toLowerCase()) && (!date || row.savedAt.startsWith(date)));
  const pageSize = 50, pages = Math.max(1, Math.ceil(reports.length / pageSize));
  const requested = params.get('page') ?? '1';
  const page = /^\d{1,9}$/.test(requested) ? Math.max(1, Math.min(pages, Number(requested))) : 1;
  const visible = reports.slice((page - 1) * pageSize, page * pageSize);
  const groups = new Map();
  for (const row of visible) {
    const day = row.savedAt.slice(0, 10);
    if (!groups.has(day)) groups.set(day, []);
    groups.get(day).push(row);
  }
  const pageUrl = target => {
    const search = new URLSearchParams();
    if (query) search.set('q', query);
    if (date) search.set('date', date);
    search.set('page', target);
    return '/?' + escape(search.toString());
  };
  const navigation = `<nav aria-label="Report pages">${page > 1 ? `<a href="${pageUrl(1)}">Newest</a><a href="${pageUrl(page - 1)}" rel="prev">Newer</a>` : ''}<span>Page ${page} of ${pages} · ${reports.length} matching runs</span>${page < pages ? `<a href="${pageUrl(page + 1)}" rel="next">Older</a>` : ''}</nav>`;
  const sections = [...groups].map(([day, runs], index) => {
    const rows = runs.map(row => `<tr><td><time>${escape(row.savedAt.slice(11).replace('Z', ' UTC'))}</time></td><td class="name">${escape(row.directory || '(root)')}${row.testName || row.environment ? `<br>${[row.testName, row.environment].filter(Boolean).map(escape).join(' · ')}` : ''}</td><td>${escape(row.workload)}</td><td>${number(row.vus)}</td><td>${number(row.duration)} s</td><td>${number(row.requests)}</td><td><span class="badge ${row.interrupted ? 'interrupted' : row.passed ? 'pass' : 'fail'}">${row.status}</span></td><td><a href="${row.html}">HTML</a> · <a href="${row.json}">JSON</a>${row[summaryKey] ? ` · <a href="/compare?${escape(new URLSearchParams({ from: row.json }).toString())}">Compare with…</a>` : ''}</td></tr>`).join('');
    return `<details class="date-group"${index === 0 ? ' open' : ''}><summary>Saved · <time datetime="${day}">${day}</time> (UTC) <span>· ${runs.length} run${runs.length === 1 ? '' : 's'} on this page</span></summary><div class="table-scroll"><table><thead><tr><th>Saved</th><th>Run</th><th>Workload</th><th>VUs</th><th>Elapsed</th><th>Requests</th><th>Result</th><th>Report</th></tr></thead><tbody>${rows}</tbody></table></div></details>`;
  }).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>LoadStride reports</title><style>
:root{color-scheme:light dark;--bg:#f3f5f8;--panel:#fff;--ink:#152437;--muted:#58677b;--line:#dce3ec;--accent:#4265eb}*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.6 system-ui,sans-serif}main{max-width:1450px;margin:auto;padding:40px 24px}header{display:flex;justify-content:space-between;align-items:center;gap:24px}h1{margin:4px 0;font-size:34px}.brand,a{color:var(--accent)}.brand{font-weight:800;font-size:20px}p{color:var(--muted);margin:8px 0}.cards{display:grid;grid-template-columns:repeat(3,1fr);gap:16px;margin:26px 0}.card,.panel{border:1px solid var(--line);background:var(--panel);border-radius:14px;padding:22px}.card strong{display:block;font-size:30px}.card span{color:var(--muted)}.panel{overflow:auto}form{display:flex;flex-wrap:wrap;align-items:center;gap:10px;margin-bottom:20px}input,button{font:inherit;padding:9px 12px;border:1px solid var(--line);border-radius:8px}input[name=q]{flex:1;min-width:180px}input[type=date]{min-width:150px}label{font-size:13px;color:var(--muted)}button{background:var(--accent);color:white;cursor:pointer}a{font-weight:600;text-decoration:none}a:hover{text-decoration:underline}table{width:100%;border-collapse:collapse;font-size:13px;text-align:left}td,th{padding:14px 10px;border-bottom:1px solid var(--line);vertical-align:top}th{color:var(--muted)}.name{min-width:210px;max-width:340px;overflow-wrap:anywhere}time{white-space:nowrap}.badge{display:inline-block;padding:3px 8px;border-radius:7px;font-size:11px;font-weight:800;white-space:nowrap}.pass{background:#def5e9;color:#0d6847}.fail{background:#ffe5e8;color:#ae2534}.interrupted{background:#fff0cb;color:#805100}nav{display:flex;flex-wrap:wrap;align-items:center;gap:18px;margin:18px 0;font-size:13px}.date-group{border-top:1px solid var(--line)}summary{padding:18px 4px;cursor:pointer;font-weight:700}summary span{font-size:13px;font-weight:400;color:var(--muted)}.table-scroll{overflow:auto}.note,footer{color:var(--muted);font-size:12px}footer{margin-top:20px}@media(max-width:650px){main{padding:24px 14px}header{display:block}.cards{grid-template-columns:1fr}h1{font-size:28px}}@media(prefers-color-scheme:dark){:root{--bg:#101720;--panel:#182230;--ink:#e4ebf6;--muted:#a1aec0;--line:#2d3b4e;--accent:#91a7ff}}
</style></head><body><main><header><div><div class="brand">LoadStride</div><h1>Performance reports</h1><p>Saved runs, endpoint metrics, and threshold results.</p></div><a href="/">Refresh reports</a></header><section class="cards"><article class="card"><span>Indexed runs</span><strong>${snapshot.reports.length}</strong></article><article class="card"><span>Passed / accounting passed</span><strong>${snapshot.reports.filter(row => row.passed && !row.interrupted).length}</strong></article><article class="card"><span>Failed / interrupted</span><strong>${snapshot.reports.filter(row => !row.passed || row.interrupted).length}</strong></article></section><section class="panel"><nav aria-label="Analysis"><a href="/compare">Compare runs</a><a href="/trends">Run trends</a></nav><form method="get" action="/"><input name="q" value="${escape(query)}" aria-label="Filter reports" placeholder="Filter by name, environment, directory or result"><label for="saved-date">Saved date (UTC)</label><input id="saved-date" type="date" name="date" value="${escape(date)}"><button type="submit">Filter</button><a href="/">Clear</a></form>${navigation}${sections || '<p>No matching completed reports. Run a test with JSON and HTML output, then refresh.</p>'}${visible.length ? navigation : ''}<p class="note">Up to 50 runs per page, grouped by saved date (UTC), newest first. Expand a date to browse its runs. Filesystem save time determines order. Index refreshes on request after the five-second cache expires. Capacity benchmark results describe accounting, not sustainable capacity.</p>${snapshot.limited ? '<p class="note">Index limit reached: at most 1,000 reports, 5,000 directories, and 10 levels. Select a narrower report directory to see older runs.</p>' : ''}</section><footer>Read-only report access · HTML and JSON pairs only · No test execution or uploads</footer></main></body></html>`;
}

export async function startReportServer({ directory = 'reports', host = '127.0.0.1', port = 8080, cacheMs = 5000 } = {}) {
  if (typeof directory !== 'string' || !directory.trim()) throw new Error('Report root must be a nonempty directory path');
  if (typeof host !== 'string' || !host || host.length > 253 || /[\s\u0000-\u001f\u007f]/.test(host)) throw new Error('Invalid report server host');
  if (!Number.isSafeInteger(port) || port < 0 || port > 65535) throw new Error('Report server port must be an integer from 0 to 65535');
  if (!Number.isSafeInteger(cacheMs) || cacheMs < 0) throw new Error('Invalid report index cache interval');
  const root = await realpath(resolve(directory));
  if (!(await lstat(root)).isDirectory()) throw new Error('Report root must be a directory');
  let cached, expires = 0, pending;
  const snapshot = async () => {
    if (cached && Date.now() < expires) return cached;
    if (!pending) pending = catalog(root).then(value => { cached = value; expires = Date.now() + cacheMs; return value; }).finally(() => { pending = undefined; });
    return pending;
  };
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store'); res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "sandbox allow-same-origin allow-forms; default-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; form-action 'self'; base-uri 'none'; frame-ancestors 'self'");
    const send = (status, body, type = 'text/plain; charset=utf-8') => {
      res.writeHead(status, { 'Content-Type': type, 'Content-Length': Buffer.byteLength(body) });
      res.end(req.method === 'HEAD' ? undefined : body);
    };
    try {
      if (!['GET', 'HEAD'].includes(req.method)) { req.resume(); res.setHeader('Allow', 'GET, HEAD'); send(405, 'Read-only report server'); return; }
      if (!req.url.startsWith('/') || req.url.length > 4096) { send(400, 'Invalid report URL'); return; }
      const [rawPath, query = ''] = req.url.split('?');
      let path;
      try { path = decodeURIComponent(rawPath); } catch { send(400, 'Invalid report URL'); return; }
      if (/[\\\u0000-\u001f\u007f]/.test(path) || path.split('/').some(part => part === '.' || part === '..')) { send(404, 'Report not found'); return; }
      if (path === '/compare' || path === '/trends') {
        const data = await snapshot();
        const [status, body] = historyView(path, data.reports, new URLSearchParams(query));
        send(status, body, 'text/html; charset=utf-8');
        return;
      }
      if (path === '/' || path === '/api/reports' || path === '/latest') {
        const data = await snapshot();
        if (path === '/latest') {
          if (!data.reports.length) { send(404, 'No completed reports'); return; }
          res.writeHead(302, { Location: data.reports[0].html }); res.end(); return;
        }
        send(200, path === '/api/reports' ? JSON.stringify(data) : indexHtml(data, new URLSearchParams(query)), path === '/api/reports' ? 'application/json; charset=utf-8' : 'text/html; charset=utf-8');
        return;
      }
      if (!path.startsWith('/reports/')) { send(404, 'Report not found'); return; }
      const parts = path.slice('/reports/'.length).split('/');
      const file = parts.pop();
      if (!['report.html', 'report.json', 'report.html.css'].includes(file) || parts.some(part => !part || part.startsWith('.'))) { send(404, 'Report not found'); return; }
      if (!(await snapshot()).reports.some(row => row.directory === parts.join('/'))) { send(404, 'Report not found'); return; }
      let handle;
      try { handle = await regularFile(root, [...parts, file]); } catch { send(404, 'Report not found'); return; }
      try {
        const stat = await handle.stat();
        const type = file.endsWith('.json') ? 'application/json; charset=utf-8' : file.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/html; charset=utf-8';
        res.writeHead(200, { 'Content-Type': type, 'Content-Length': stat.size });
        if (req.method === 'HEAD') res.end();
        else await pipeline(handle.createReadStream({ autoClose: false }), res);
      } finally { await handle.close(); }
    } catch {
      if (!res.headersSent && !res.destroyed) send(500, 'Unable to read reports');
      else res.destroy();
    }
  });
  server.headersTimeout = 10000; server.requestTimeout = 30000;
  await new Promise((done, reject) => {
    server.once('error', reject);
    server.listen({ host, port }, () => { server.removeListener('error', reject); done(); });
  });
  const address = server.address();
  return { server, root, url: `http://${host.includes(':') ? '[' + host + ']' : host}:${address.port}`,
    close: () => new Promise((done, reject) => { server.close(error => error ? reject(error) : done()); server.closeAllConnections(); }) };
}
