import test from 'node:test';
import assert from 'node:assert/strict';
import { stageProfile } from '../src/stages.js';
import { normalizeOptions } from '../src/options.js';
import { environmentOptions, mergeOptions } from '../src/config.js';
import { constantArrivalRate } from '../src/executors.js';
import { Metrics } from '../src/metrics.js';
import { run } from '../src/index.js';
import { htmlReport } from '../src/report.js';

const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-6, `${actual} != ${expected}`);
test('profiles interpolate ramps, holds, and zero-rate plateaus and invert integrated arrivals', () => {
  const profile = stageProfile([{ duration: 1000, target: 10 }, { duration: 1000, target: 10 },
    { duration: 1000, target: 0 }, { duration: 1000, target: 0 }, { duration: 1000, target: 10 }], 0);
  close(profile.valueAt(500), 5);
  close(profile.valueAt(1500), 10);
  close(profile.valueAt(2500), 5);
  close(profile.valueAt(3500), 0);
  close(profile.area, 25);
  close(profile.timeForArea(0), 0);
  close(profile.timeForArea(20), 4000); // Resume after the zero plateau.
  for (let index = 1; index < 25; index++) close(profile.areaAt(profile.timeForArea(index)), index);
});

test('ramping configuration validates stages, initial targets, and mode transitions', () => {
  const stages = [{ duration: '1s', target: 10 }, { duration: '2s', target: 0 }];
  const normalized = normalizeOptions({ stages });
  assert.equal(normalized.executor, 'ramping-vus');
  assert.equal(normalized.duration, 3000);
  assert.equal(normalized.startVUs, 0);
  assert.equal(normalized.stages[0].duration, 1000);
  for (const options of [
    { stages: [] }, { stages: 'no' }, { stages, duration: '1s' }, { stages, iterations: 1 },
    { stages, rate: 10 }, { stages: [{ duration: '0s', target: 1 }] },
    { stages: [{ duration: '1s', target: -1 }] }, { stages: [{ duration: '1s', target: 1.5 }] },
    { stages, startVUs: -1 }, { stages, startRate: 1 }, { stages, maxVUs: 5 },
    { stages, executor: 'constant-vus' }, { executor: 'ramping-arrival-rate' },
    { executor: 'ramping-arrival-rate', stages, startVUs: 1 },
    { stages: [{ duration: '600h', target: 1 }, { duration: '600h', target: 1 }] },
  ]) assert.throws(() => normalizeOptions(options));
  const ramp = mergeOptions({ rate: 50, duration: '1s', maxVUs: 20 }, environmentOptions({
    LOADSTRIDE_EXECUTOR: 'ramping-vus', LOADSTRIDE_STAGES: JSON.stringify(stages), LOADSTRIDE_START_VUS: '2',
  }));
  assert.equal(normalizeOptions(ramp).startVUs, 2);
  assert.equal(ramp.rate, undefined);
  assert.equal(ramp.duration, undefined);
  assert.equal(ramp.maxVUs, undefined);
  assert.equal(normalizeOptions(mergeOptions(ramp, { rate: 20, duration: '1s' })).executor, 'constant-arrival-rate');
  assert.equal(normalizeOptions(mergeOptions(ramp, { iterations: 10 })).executor, 'constant-vus');
  assert.throws(() => environmentOptions({ LOADSTRIDE_STAGES: 'invalid' }), /JSON/);
});

async function simulate(stages, startRate = 0, stall = 0, scheduling = 'timer') {
  const options = normalizeOptions({ executor: 'ramping-arrival-rate', stages, startRate, maxVUs: 5, scheduling });
  const metrics = new Metrics();
  let time = 0;
  const starts = [];
  const scheduler = await constantArrivalRate({ options, metrics, started: 0,
    signal: new AbortController().signal,
    execute: async (vu, index) => { starts.push({ time, index }); metrics.iterationsStarted++; },
  }, { now: () => time, wait: async ms => { time += ms; }, yield: async () => {
    if (scheduling === 'precision') time += .125;
    if (starts.length === 1) { time += stall; stall = 0; }
    for (let i = 0; i < 5; i++) await Promise.resolve();
  } });
  return { starts, metrics, scheduler, time, options };
}

test('precision ramping arrivals preserve integrated demand and zero-rate pauses', async () => {
  const result = await simulate([{ duration: 10, target: 2000 }, { duration: 10, target: 0 },
    { duration: 10, target: 0 }, { duration: 10, target: 2000 }], 0, 0, 'precision');
  assert.equal(result.scheduler.plannedIterations, 30);
  assert.equal(result.starts.length + result.metrics.droppedIterations, 30);
  assert.ok(result.starts.every(s => s.time < 20 || s.time >= 30));
  assert.ok(result.starts.every(s => s.time < 40));
});

test('ramping arrivals follow integrated demand instead of restarting a scheduler per stage', async () => {
  const result = await simulate([{ duration: 1000, target: 10 }, { duration: 1000, target: 0 }]);
  assert.equal(result.scheduler.plannedIterations, 10);
  assert.equal(result.starts.length, 10);
  assert.equal(result.metrics.droppedIterations, 0);
  close(result.starts[1].time, Math.sqrt(200000));
  close(result.starts[5].time, 1000);
  assert.ok(result.starts.every(s => s.time < 2000));
  assert.equal(result.time, 2000);
});

test('ramping arrivals respect zero plateaus and account for scheduler stalls', async () => {
  const stages = [{ duration: 1000, target: 0 }, { duration: 1000, target: 0 }, { duration: 1000, target: 10 }];
  const result = await simulate(stages, 10);
  assert.equal(result.starts.length, 10);
  assert.ok(result.starts.every(s => s.time < 1000 || s.time >= 2000));
  const stalled = await simulate([{ duration: 1000, target: 10 }, { duration: 1000, target: 0 }], 0, 1400);
  assert.ok(stalled.scheduler.droppedByReason.scheduler > 0);
  assert.equal(stalled.starts.length + stalled.metrics.droppedIterations, 10);
  assert.equal(new Set(stalled.starts.map(s => s.time)).size, stalled.starts.length);
  const empty = await simulate([{ duration: 500, target: 0 }]);
  assert.equal(empty.starts.length, 0);
  assert.equal(empty.time, 500);
});

test('ramping VUs retire between iterations, pause at zero, and reactivate without overlapping IDs', async () => {
  const active = new Set(), times = [];
  let origin, peak = 0;
  const report = await run({ options: { executor: 'ramping-vus', startVUs: 4,
    stages: [{ duration: '50ms', target: 0 }, { duration: '80ms', target: 0 },
      { duration: '60ms', target: 3 }, { duration: '50ms', target: 3 }] },
    default: async ({ vu, sleep }) => {
      origin ??= performance.now();
      times.push(performance.now() - origin);
      assert.equal(active.has(vu), false);
      active.add(vu); peak = Math.max(peak, active.size);
      await sleep(0.015);
      active.delete(vu);
    },
  });
  assert.equal(report.passed, true);
  assert.equal(report.interrupted, false);
  assert.ok(peak <= 4 && peak >= 2);
  assert.ok(times.some(t => t >= 160));
  assert.ok(times.every(t => t < 65 || t >= 125));
  assert.equal(report.options.duration, 240);
  const html = htmlReport(report);
  assert.match(html, /Configured load stages/);
  assert.match(html, /Target VUs/);
  assert.match(html, /4 VUs/);
});

test('both ramping executors cancel cooperative work at graceful deadline', async () => {
  for (const executor of ['ramping-vus', 'ramping-arrival-rate']) {
    const report = await run({ options: { executor, stages: [{ duration: '30ms', target: 1 }],
      ...(executor === 'ramping-vus' ? { startVUs: 1 } : { startRate: 1, maxVUs: 1 }), gracefulStop: '20ms' },
      default: async ({ sleep }) => sleep(10) });
    assert.equal(report.interrupted, true);
    assert.ok(report.duration < 1);
  }
});
