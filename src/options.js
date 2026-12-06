import { metricDefinitions } from './custom-metrics.js';
import { stageProfile } from './stages.js';
import { browserMetrics } from './browser.js';

export function duration(value, name = 'duration') {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 2147483647) return value;
  const match = /^(\d+(?:\.\d+)?)(ms|s|m|h)$/.exec(String(value));
  if (!match) throw new Error(`${name} must be positive milliseconds or a duration like 500ms, 10s, 2m`);
  const ms = Number(match[1]) * { ms: 1, s: 1000, m: 60000, h: 3600000 }[match[2]];
  if (!Number.isFinite(ms) || ms <= 0 || ms > 2147483647) throw new Error(`${name} must be between 0 and 2147483647 milliseconds`);
  return ms;
}

export function normalizeOptions(input = {}) {
  const options = { executor: input.stages !== undefined ? 'ramping-vus' : input.rate === undefined ? 'constant-vus' : 'constant-arrival-rate', vus: 1, timeout: '10s', gracefulStop: '5s', thresholds: {}, ...input };
  options.engine ??= 'http';
  if (!['http', 'browser'].includes(options.engine)) throw new Error('engine must be http or browser');
  if (options.engine === 'browser') {
    metricDefinitions(options.customMetrics);
    if (options.executor !== 'constant-vus') throw new Error('Browser engine currently supports constant-vus only');
    if (options.browser !== undefined && (!options.browser || typeof options.browser !== 'object' || Array.isArray(options.browser))) throw new Error('browser must be an options object');
    options.browser = { type: 'chromium', headless: true, processes: 1, session: 'iteration', maxVUs: 20, ...options.browser };
    if (Object.keys(options.browser).some(key => !['type', 'headless', 'processes', 'session', 'maxVUs'].includes(key))) throw new Error('Unknown browser option');
    if (!Number.isSafeInteger(options.browser.maxVUs) || options.browser.maxVUs < 1 || options.browser.maxVUs > 100000) throw new Error('browser.maxVUs must be an integer from 1 to 100000');
    if (options.vus > options.browser.maxVUs) throw new Error(`Browser VUs exceed browser.maxVUs (${options.browser.maxVUs}); set --browser-max-vus or browser.maxVUs explicitly after calibrating the host`);
    if (!['chromium', 'firefox', 'webkit'].includes(options.browser.type) || typeof options.browser.headless !== 'boolean'
      || !Number.isSafeInteger(options.browser.processes) || options.browser.processes < 1 || options.browser.processes > 4
      || !['iteration', 'vu'].includes(options.browser.session)) throw new Error('Invalid browser type, headless flag, process count (1–4), or session (iteration|vu)');
    for (const [name, type] of Object.entries(browserMetrics)) if (options.customMetrics?.[name] !== undefined && options.customMetrics[name] !== type) throw new Error(`Browser metric type cannot be changed: ${name}`);
    options.customMetrics = { ...browserMetrics, ...options.customMetrics };
  } else if (options.browser !== undefined) throw new Error('browser options require engine: browser');
  if (!['constant-vus', 'constant-arrival-rate', 'ramping-vus', 'ramping-arrival-rate'].includes(options.executor)) throw new Error('Unknown executor');
  options.customMetrics = metricDefinitions(options.customMetrics);
  const ramping = options.executor.startsWith('ramping-');
  const arrival = options.executor.endsWith('arrival-rate');
  if (ramping) {
    if (options.duration !== undefined || options.iterations !== undefined || options.rate !== undefined) throw new Error('Ramping executors use stages instead of duration, iterations, or rate');
    if (!Array.isArray(options.stages) || options.stages.length < 1 || options.stages.length > 1000) throw new Error('stages must be an array of 1 to 1000 stages');
    const limit = arrival ? 1000000 : 100000;
    options.stages = options.stages.map((stage, i) => {
      if (!stage || !Number.isSafeInteger(stage.target) || stage.target < 0 || stage.target > limit) throw new Error(`Stage ${i + 1} target must be an integer from 0 to ${limit}`);
      return { duration: duration(stage.duration, `Stage ${i + 1} duration`), target: stage.target };
    });
    const initialKey = arrival ? 'startRate' : 'startVUs';
    options[initialKey] ??= 0;
    if (!Number.isSafeInteger(options[initialKey]) || options[initialKey] < 0 || options[initialKey] > limit) throw new Error(`${initialKey} must be an integer from 0 to ${limit}`);
    if (options[arrival ? 'startVUs' : 'startRate'] !== undefined) throw new Error('Initial target does not match executor');
    options.duration = options.stages.reduce((total, s) => total + s.duration, 0);
  } else if (options.stages !== undefined || options.startVUs !== undefined || options.startRate !== undefined) {
    throw new Error('stages and initial targets require a ramping executor');
  }
  if (!Number.isSafeInteger(options.vus) || options.vus < 1 || options.vus > 100000) {
    throw new Error('vus must be an integer between 1 and 100000');
  }
  if (options.iterations !== undefined && (!Number.isSafeInteger(options.iterations) || options.iterations < 1)) {
    throw new Error('iterations must be a positive integer (total across all VUs)');
  }
  if (options.duration !== undefined && options.iterations !== undefined) throw new Error('Choose duration or iterations, not both');
  if (options.duration === undefined && options.iterations === undefined) options.duration = '10s';
  if (options.duration !== undefined) options.duration = duration(options.duration);
  if (arrival) {
    options.scheduling ??= 'timer';
    if (!['timer', 'precision'].includes(options.scheduling)) throw new Error('scheduling must be timer or precision');
    if (options.iterations !== undefined) throw new Error('constant-arrival-rate requires duration, not iterations');
    if (!ramping && (!Number.isSafeInteger(options.rate) || options.rate < 1 || options.rate > 1000000)) throw new Error('rate must be an integer between 1 and 1000000 iterations per second');
    options.maxVUs ??= options.vus;
    if (!Number.isSafeInteger(options.maxVUs) || options.maxVUs < 1 || options.maxVUs > 100000) throw new Error('maxVUs must be an integer between 1 and 100000');
    const planned = ramping ? stageProfile(options.stages, options.startRate).area : options.duration * options.rate / 1000;
    if (!Number.isSafeInteger(Math.ceil(planned))) throw new Error('Planned arrival count exceeds the safe integer limit');
  } else if (options.scheduling !== undefined) {
    throw new Error('scheduling requires an arrival-rate executor');
  } else if (options.rate !== undefined || options.maxVUs !== undefined) {
    throw new Error('rate and maxVUs require the constant-arrival-rate executor');
  }
  options.timeout = duration(options.timeout, 'timeout');
  options.gracefulStop = duration(options.gracefulStop, 'gracefulStop');
  if (options.duration !== undefined && options.duration + options.gracefulStop > 2147483647) throw new Error('duration + gracefulStop exceeds the Node.js timer limit');
  return options;
}
