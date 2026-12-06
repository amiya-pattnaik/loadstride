import { performance, monitorEventLoopDelay } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { normalizeOptions } from './options.js';
import { Metrics, compileThresholds, evaluateThresholds } from './metrics.js';
import { createHttp } from './http.js';
import { CookieJar } from './cookies.js';
import { createBrowserRuntime } from './browser.js';
import { runScenarios } from './scenarios.js';
import { progressSampler } from './progress.js';
import { constantVUs, constantArrivalRate, rampingVUs } from './executors.js';
import { compileScopedThresholds, evaluateScopedThresholds } from './scoped-thresholds.js';

export async function run(scenario, overrides = {}, observer = {}) {
  if ((overrides.scenarios ?? scenario.options?.scenarios) !== undefined) return runScenarios(scenario, overrides, observer, runSingle);
  return runSingle(scenario, overrides, observer);
}

async function runSingle(scenario, overrides = {}, { signal, onProgress, progressInterval = 1000 } = {}, internal = {}) {
  const iteration = typeof scenario === 'function' ? scenario : scenario.default;
  if (typeof iteration !== 'function') throw new Error('Test must export a default iteration function');
  if (onProgress !== undefined && typeof onProgress !== 'function') throw new Error('onProgress must be a function');
  if (!Number.isSafeInteger(progressInterval) || progressInterval < 100 || progressInterval > 2147483647) throw new Error('progressInterval must be an integer from 100 to 2147483647 milliseconds');
  const options = normalizeOptions({ ...scenario.options, ...overrides });
  const rules = compileThresholds(options.thresholds, options.customMetrics);
  const scopedRules = compileScopedThresholds(options.scopedThresholds);
  const controller = new AbortController();
  const abort = () => controller.abort(signal.reason);
  if (signal?.aborted) abort();
  else signal?.addEventListener('abort', abort, { once: true });
  const metrics = new Metrics(options.customMetrics);
  metrics.breakdowns.reserve([...(internal.scopeReservations ?? []), ...scopedRules.map(rule => rule.scope)]);
  internal.metrics = metrics;
  internal.options = options;
  const lag = monitorEventLoopDelay({ resolution: 20 });
  const sessions = new Map();
  const lifecycleMetrics = new Metrics();
  const lifecycleContext = { http: createHttp(lifecycleMetrics, controller.signal, options.timeout), signal: controller.signal };
  const check = (value, predicates) => {
    let passed = true;
    for (const [name, predicate] of Object.entries(predicates)) {
      let result = false;
      try {
        const outcome = predicate(value);
        if (outcome && typeof outcome.then === 'function') throw new Error('Check predicates must be synchronous');
        result = Boolean(outcome);
      } catch { /* Failed predicate. */ }
      metrics.check(name, result);
      passed &&= result;
    }
    return passed;
  };
  const sleep = async seconds => {
    if (!Number.isFinite(seconds) || seconds < 0) throw new Error('sleep expects nonnegative seconds');
    await delay(seconds * 1000, undefined, { signal: controller.signal });
  };
  const context = { check, sleep, transaction: (name, callback) => metrics.breakdowns.transaction(name, callback),
    metrics: metrics.custom.api, scenario: internal.name ?? 'default', signal: controller.signal };
  let timer, progressTimer, progressError, data, started, elapsed, loopStart, browserRuntime, expect;
  let activeVUs = 0;
  const sample = progressSampler(options, metrics);
  const emit = phase => onProgress?.(sample({ phase, activeVUs, elapsed: elapsed ?? (started === undefined ? 0 : (performance.now() - started) / 1000) }));
  try {
    if (controller.signal.aborted) throw new Error('Run aborted before start');
    emit('setup');
    if (options.engine === 'browser') {
      browserRuntime = await createBrowserRuntime(options, controller.signal, metrics);
      const assertions = await import('playwright/test');
      expect = assertions.expect.configure({ timeout: options.timeout });
    }
    data = internal.data;
    if (scenario.setup) data = await scenario.setup(lifecycleContext);
    started = performance.now();
    internal.started = started;
    loopStart = performance.eventLoopUtilization();
    lag.enable();
    emit('running');
    if (onProgress) {
      progressTimer = setInterval(() => {
        try { emit('running'); }
        catch (error) { progressError = error; controller.abort(error); clearInterval(progressTimer); }
      }, progressInterval);
    }
    if (options.duration !== undefined) {
      timer = setTimeout(() => controller.abort(new Error('Graceful stop expired')), options.duration + options.gracefulStop);
    }
    async function execute(vu, index) {
      metrics.iterationsStarted++;
      activeVUs++;
      internal.activity?.(1);
      metrics.peakVUs = Math.max(metrics.peakVUs, activeVUs);
      const iterationStarted = performance.now();
      let failed = false;
      try {
        if (!sessions.has(vu)) {
          const cookies = new CookieJar();
          const session = { state: {}, cookies, reset() { cookies.clear(); this.state = {}; } };
          sessions.set(vu, { session, http: createHttp(metrics, controller.signal, options.timeout, cookies) });
        }
        if (browserRuntime && options.browser.session === 'iteration') sessions.get(vu).session.reset();
        const browserContext = browserRuntime ? await browserRuntime.acquire(vu) : {};
        await iteration({ ...context, ...sessions.get(vu), ...browserContext, expect, vu, iteration: index, data });
        metrics.iterations++;
      } catch (error) {
        failed = true;
        if (!controller.signal.aborted) { metrics.iterationErrors++; metrics.error(error); }
      } finally {
        if (browserRuntime) await browserRuntime.release(vu, failed);
        if (failed && browserRuntime) sessions.get(vu)?.session.reset();
        metrics.iterationDuration(performance.now() - iterationStarted); activeVUs--; internal.activity?.(-1);
      }
    }
    const executor = { 'constant-vus': constantVUs, 'constant-arrival-rate': constantArrivalRate,
      'ramping-vus': rampingVUs, 'ramping-arrival-rate': constantArrivalRate }[options.executor];
    const scheduler = await executor({ options, signal: controller.signal, started, execute, metrics });
    await browserRuntime?.close();
    clearInterval(progressTimer);
    if (progressError) throw progressError;
    elapsed = Math.max((performance.now() - started) / 1000, 0.000001);
    const summary = metrics.summary(elapsed);
    const breakdowns = metrics.breakdowns.summary(elapsed);
    const thresholds = [...evaluateThresholds(rules, summary), ...evaluateScopedThresholds(scopedRules, breakdowns)];
    const result = {
      version: 1, options, duration: elapsed, metrics: summary, statuses: metrics.statuses,
      ...breakdowns,
      peakVUs: metrics.peakVUs, checkResults: metrics.checkResults(), scheduler, thresholds, errors: metrics.errors, interrupted: controller.signal.aborted,
      generator: { eventLoopUtilization: performance.eventLoopUtilization(loopStart).utilization,
        eventLoopDelayP99: lag.count ? lag.percentile(99) / 1e6 : 0 },
      passed: !controller.signal.aborted && metrics.iterationErrors === 0 && thresholds.every(t => t.passed),
    };
    clearTimeout(timer);
    if (scenario.teardown) { emit('teardown'); await scenario.teardown(data, lifecycleContext); }
    if (controller.signal.aborted) { result.interrupted = true; result.passed = false; }
    emit(result.interrupted ? 'interrupted' : 'finished');
    internal.finished = true;
    return result;
  } finally {
    await browserRuntime?.close();
    clearInterval(progressTimer);
    clearTimeout(timer);
    lag.disable();
    signal?.removeEventListener('abort', abort);
  }
}
