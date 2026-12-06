import { performance } from 'node:perf_hooks';
import { endpointLabel } from './breakdowns.js';

export const browserMetrics = {
  browser_reqs: 'counter', browser_req_failed: 'rate', browser_req_duration: 'trend',
  browser_data_received: 'counter', browser_page_errors: 'counter', browser_navigation_duration: 'trend', browser_dom_content_loaded: 'trend',
};

export async function loadPlaywright() {
  try { return await import('playwright'); }
  catch (error) {
    if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error;
    throw new Error('Browser support requires optional packages: npm install --no-save playwright acorn; then npx playwright install chromium');
  }
}

// Request metrics are browser network observations, not Node fetch measurements.
function observe(context, metrics) {
  const starts = new Map(), pending = new Set();
  const api = metrics.custom.api;
  const finish = (request, failed = false) => {
    const entry = starts.get(request);
    if (entry === undefined) return;
    const { started, endpoint } = entry;
    starts.delete(request);
    const task = (async () => {
      const timing = request.timing();
      const ms = timing.responseEnd >= 0 ? timing.responseEnd : performance.now() - started;
      let status = 0, bytes = 0;
      try {
        status = (await request.response())?.status() ?? 0;
        if (!failed) bytes = (await request.sizes()).responseBodySize;
      } catch { /* Closed contexts can make network details unavailable. */ }
      api.browser_reqs.add(1);
      api.browser_req_failed.add(failed || status < 200 || status >= 400);
      api.browser_req_duration.add(Math.max(0, ms));
      api.browser_data_received.add(Math.max(0, bytes));
      metrics.breakdowns.request('browser', endpoint, Math.max(0, ms), status, Math.max(0, bytes), failed || status < 200 || status >= 400);
      if (request.isNavigationRequest() && !failed && status >= 200 && status < 400) api.browser_navigation_duration.add(Math.max(0, ms));
    })().catch(error => { metrics.error(error); }).finally(() => pending.delete(task));
    pending.add(task);
  };
  context.on('request', request => {
    if (/^https?:/.test(request.url())) starts.set(request, { started: performance.now(), endpoint: endpointLabel(request.method(), request.url()) });
  });
  context.on('requestfinished', request => finish(request));
  context.on('requestfailed', request => finish(request, true));
  const pageError = () => api.browser_page_errors.add(1);
  context.on('page', page => {
    page.on('pageerror', pageError);
    page.on('domcontentloaded', () => {
      const task = page.evaluate(() => performance.getEntriesByType('navigation')[0]?.domContentLoadedEventEnd)
        .then(ms => { if (Number.isFinite(ms) && ms > 0) api.browser_dom_content_loaded.add(ms); })
        .catch(() => {}).finally(() => pending.delete(task));
      pending.add(task);
    });
  });
  return async () => {
    for (const request of starts.keys()) finish(request, true);
    while (pending.size) await Promise.all([...pending]);
  };
}

export async function createBrowserRuntime(options, signal, metrics, library) {
  const playwright = library ?? await loadPlaywright();
  const processes = [], contexts = new Map();
  let closing = false, closingPromise;
  const closeEntry = async entry => {
    await entry.context.close().catch(() => {});
    await entry.drain();
  };
  const close = () => closingPromise ??= (async () => {
    closing = true;
    await Promise.all([...contexts.values()].map(closeEntry));
    contexts.clear();
    await Promise.all(processes.map(browser => browser.close().catch(() => {})));
  })();
  const abort = () => { void close(); };
  signal.addEventListener('abort', abort, { once: true });
  try {
    for (let i = 0; i < Math.min(options.vus, options.browser.processes); i++) {
      if (signal.aborted) throw new Error('Browser startup interrupted');
      const browser = await playwright[options.browser.type].launch({ headless: options.browser.headless, timeout: options.timeout });
      processes.push(browser);
      if (signal.aborted || closing) { await browser.close(); throw new Error('Browser startup interrupted'); }
    }
  } catch (error) { await close(); signal.removeEventListener('abort', abort); throw error; }
  return {
    async acquire(vu) {
      if (signal.aborted || closing) throw new Error('Browser run interrupted');
      if (!contexts.has(vu)) {
        const context = await processes[(vu - 1) % processes.length].newContext({ serviceWorkers: 'block' });
        if (signal.aborted || closing) { await context.close(); throw new Error('Browser run interrupted'); }
        const entry = { context, drain: observe(context, metrics) };
        contexts.set(vu, entry);
        context.setDefaultTimeout(options.timeout);
        context.setDefaultNavigationTimeout(options.timeout);
        entry.page = await context.newPage();
      }
      const entry = contexts.get(vu);
      if (signal.aborted || closing) throw new Error('Browser run interrupted');
      return { page: entry.page, context: entry.context };
    },
    async release(vu, failed = false) {
      if (options.browser.session === 'iteration' || failed) {
        const entry = contexts.get(vu);
        contexts.delete(vu);
        if (entry) await closeEntry(entry);
      }
    },
    async close() { signal.removeEventListener('abort', abort); await close(); },
  };
}
