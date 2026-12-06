import { performance, monitorEventLoopDelay } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { Metrics, compileThresholds, evaluateThresholds } from './metrics.js';
import { metricDefinitions } from './custom-metrics.js';
import { normalizeOptions, duration } from './options.js';
import { createHttp } from './http.js';
import { progressSampler } from './progress.js';
import { compileScopedThresholds, evaluateScopedThresholds, validateScopeReservations } from './scoped-thresholds.js';

export function prepareScenarios(module, overrides = {}) {
  const options = { ...module.options, ...overrides };
  if ((options.engine !== undefined && options.engine !== 'http') || options.browser !== undefined) throw new Error('Multiple scenarios are currently HTTP-only');
  const workloads = ['executor', 'vus', 'rate', 'maxVUs', 'duration', 'iterations', 'stages', 'startVUs', 'startRate', 'scheduling'];
  if (workloads.some(key => options[key] !== undefined)) throw new Error('Multiple scenarios define workloads inside options.scenarios; remove global workload flags or LOADSTRIDE_ workload settings');
  if (!options.scenarios || typeof options.scenarios !== 'object' || Array.isArray(options.scenarios)
    || Object.keys(options.scenarios).length < 1 || Object.keys(options.scenarios).length > 50) throw new Error('scenarios must contain 1 to 50 named scenarios');
  const definitions = { ...metricDefinitions(options.customMetrics) };
  const scopedRules = compileScopedThresholds(options.scopedThresholds);
  const entries = Object.entries(options.scenarios).map(([name, config]) => {
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(name) || !config || typeof config !== 'object' || Array.isArray(config)) throw new Error(`Invalid scenario: ${name}`);
    const { exec = 'default', startTime = 0, ...workload } = config;
    const iteration = typeof exec === 'function' ? exec : typeof exec === 'string' && Object.hasOwn(module, exec) ? module[exec] : undefined;
    if (typeof iteration !== 'function') throw new Error(`Scenario ${name} must select an exported function with exec`);
    const offset = startTime === 0 || /^0(?:\.0+)?(?:ms|s|m|h)$/.test(String(startTime)) ? 0 : duration(startTime, `${name} startTime`);
    const shared = Object.fromEntries(['timeout', 'gracefulStop'].filter(key => options[key] !== undefined).map(key => [key, options[key]]));
    const raw = { ...shared, ...workload, customMetrics: { ...options.customMetrics, ...workload.customMetrics } };
    const normalized = normalizeOptions(raw);
    if (normalized.engine === 'browser') throw new Error('Browser engine currently supports a single workload; multiple scenarios are HTTP-only');
    if (normalized.duration !== undefined && offset + normalized.duration + normalized.gracefulStop > 2147483647) throw new Error(`Scenario ${name} exceeds the timer limit`);
    for (const [metric, type] of Object.entries(normalized.customMetrics)) {
      if (definitions[metric] && definitions[metric] !== type) throw new Error(`Conflicting custom metric type: ${metric}`);
      definitions[metric] = type;
    }
    compileThresholds(normalized.thresholds, normalized.customMetrics);
    const childScopedRules = compileScopedThresholds(normalized.scopedThresholds);
    const scopeReservations = [...scopedRules, ...childScopedRules].map(rule => rule.scope);
    validateScopeReservations(scopeReservations);
    return { name, iteration, offset, raw, options: normalized, scopedRules: childScopedRules, scopeReservations };
  });
  metricDefinitions(definitions);
  const rules = compileThresholds(options.thresholds ?? {}, definitions);
  return { entries, definitions, rules, scopedRules, options };
}

export async function runScenarios(module, overrides, { signal, onProgress, progressInterval = 1000 } = {}, runSingle) {
  if (onProgress !== undefined && typeof onProgress !== 'function') throw new Error('onProgress must be a function');
  if (!Number.isSafeInteger(progressInterval) || progressInterval < 100 || progressInterval > 2147483647) throw new Error('progressInterval must be an integer from 100 to 2147483647 milliseconds');
  const plan = prepareScenarios(module, overrides);
  const controller = new AbortController();
  const abort = () => controller.abort(signal.reason);
  if (signal?.aborted) abort(); else signal?.addEventListener('abort', abort, { once: true });
  const states = plan.entries.map(entry => ({ name: entry.name, options: entry.options,
    metrics: new Metrics(entry.options.customMetrics), scopeReservations: entry.scopeReservations, active: 0, started: undefined, finished: false }));
  const total = new Metrics(plan.definitions);
  total.breakdowns.reserve(plan.scopedRules.map(rule => rule.scope));
  const horizon = plan.entries.every(e => e.options.duration !== undefined)
    ? Math.max(...plan.entries.map(e => e.offset + e.options.duration)) : undefined;
  let active = 0, started, elapsed, timer, observerError;
  const lag = monitorEventLoopDelay({ resolution: 20 });
  let loopStart;
  const globalOptions = { executor: 'multiple-scenarios', vus: plan.entries.reduce((sum, e) => sum +
    (e.options.maxVUs ?? (e.options.stages ? Math.max(e.options.startVUs, ...e.options.stages.map(s => s.target)) : e.options.vus)), 0),
    ...(horizon === undefined ? {} : { duration: horizon }), customMetrics: plan.definitions,
    thresholds: plan.options.thresholds ?? {},
    ...(plan.options.scopedThresholds === undefined ? {} : { scopedThresholds: plan.options.scopedThresholds }),
    scenarios: Object.fromEntries(plan.entries.map(e => [e.name, { ...e.options, startTime: e.offset }])) };
  const lifecycle = { http: createHttp(new Metrics(), controller.signal, duration(plan.options.timeout ?? '10s', 'timeout')), signal: controller.signal };
  const emit = phase => {
    if (!onProgress) return;
    const seconds = elapsed ?? (started === undefined ? 0 : (performance.now() - started) / 1000);
    const snapshots = states.map(state => {
      const waiting = state.started === undefined;
      const snapshot = progressSampler(state.options, state.metrics)({ elapsed: waiting ? 0 : Math.max(0, performance.now() - state.started) / 1000,
        activeVUs: state.active, phase: waiting ? 'waiting' : state.finished ? 'finished' : 'running' });
      if (state.finished) { snapshot.progress = 1; snapshot.targetRate = snapshot.targetRate === null ? null : 0; snapshot.targetVUs = snapshot.targetVUs === null ? null : 0; }
      return { name: state.name, ...snapshot };
    });
    const sum = key => snapshots.reduce((value, s) => value + (s[key] ?? 0), 0);
    onProgress({ phase: phase === 'running' && horizon !== undefined && seconds * 1000 >= horizon ? 'draining' : phase,
      elapsed: seconds, duration: horizon === undefined ? null : horizon / 1000,
      progress: horizon === undefined ? snapshots.reduce((value, s) => value + s.progress, 0) / snapshots.length : Math.min(1, seconds * 1000 / horizon),
      activeVUs: active, targetVUs: sum('targetVUs'), targetRate: null, stage: null, totalStages: 0,
      requests: sum('requests'), failedRequests: sum('failedRequests'), failedChecks: sum('failedChecks'),
      iterationErrors: sum('iterationErrors'), iterationsStarted: sum('iterationsStarted'), iterationsCompleted: sum('iterationsCompleted'),
      totalIterations: null, droppedIterations: sum('droppedIterations'), scenarios: snapshots });
  };
  try {
    if (controller.signal.aborted) throw new Error('Run aborted before start');
    emit('setup');
    const data = module.setup ? await module.setup(lifecycle) : undefined;
    started = performance.now(); loopStart = performance.eventLoopUtilization(); lag.enable();
    emit('running');
    if (onProgress) timer = setInterval(() => {
      try { emit('running'); } catch (error) { observerError = error; controller.abort(error); clearInterval(timer); }
    }, progressInterval);
    const empty = (entry, state) => ({ version: 1, name: entry.name, startTime: entry.offset / 1000,
      options: entry.options, duration: 0, metrics: state.metrics.summary(0.000001), statuses: {}, peakVUs: 0, checkResults: [],
      ...state.metrics.breakdowns.summary(0.000001),
      thresholds: [...evaluateThresholds(compileThresholds(entry.options.thresholds, entry.options.customMetrics), state.metrics.summary(0.000001)),
        ...evaluateScopedThresholds(entry.scopedRules, state.metrics.breakdowns.summary(0.000001))],
      errors: [], interrupted: true, passed: false, generator: { eventLoopUtilization: 0, eventLoopDelayP99: 0 } });
    const jobs = plan.entries.map(async (entry, index) => {
      const state = states[index];
      if (entry.offset) {
        try { await delay(Math.max(0, started + entry.offset - performance.now()), undefined, { signal: controller.signal }); }
        catch (error) { if (!controller.signal.aborted) throw error; return empty(entry, state); }
      }
      await Promise.resolve(); // Schedule all jobs before executing synchronous user code.
      if (controller.signal.aborted) return empty(entry, state);
      state.data = data;
      state.activity = delta => { state.active += delta; active += delta; total.peakVUs = Math.max(total.peakVUs, active); };
      const report = await runSingle({ default: entry.iteration, options: entry.raw }, {}, { signal: controller.signal }, state);
      return { ...report, name: entry.name, startTime: entry.offset / 1000 };
    });
    let reports;
    try { reports = await Promise.all(jobs); }
    catch (error) { controller.abort(error); await Promise.allSettled(jobs); throw error; }
    clearInterval(timer);
    if (observerError) throw observerError;
    elapsed = Math.max((performance.now() - started) / 1000, 0.000001);
    for (const state of states) total.merge(state.metrics);
    const metrics = total.summary(elapsed);
    const breakdowns = total.breakdowns.summary(elapsed);
    const thresholds = [...evaluateThresholds(plan.rules, metrics), ...evaluateScopedThresholds(plan.scopedRules, breakdowns)];
    const interrupted = controller.signal.aborted || reports.some(r => r.interrupted);
    const result = { version: 1, options: globalOptions, duration: elapsed, metrics, thresholds,
      ...breakdowns,
      scenarios: reports, statuses: total.statuses, checkResults: total.checkResults(), peakVUs: total.peakVUs,
      errors: total.errors, interrupted, passed: !interrupted && reports.every(r => r.passed) && thresholds.every(t => t.passed),
      generator: { eventLoopUtilization: performance.eventLoopUtilization(loopStart).utilization,
        eventLoopDelayP99: lag.count ? lag.percentile(99) / 1e6 : 0 } };
    if (module.teardown) { emit('teardown'); await module.teardown(data, lifecycle); }
    if (controller.signal.aborted) { result.interrupted = true; result.passed = false; }
    emit(result.interrupted ? 'interrupted' : 'finished');
    return result;
  } finally { clearInterval(timer); lag.disable(); signal?.removeEventListener('abort', abort); }
}
