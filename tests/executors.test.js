import test from 'node:test';
import assert from 'node:assert/strict';
import { constantArrivalRate } from '../src/executors.js';
import { Metrics, compileThresholds, evaluateThresholds } from '../src/metrics.js';
import { normalizeOptions } from '../src/options.js';

async function simulate({ rate = 100, duration = 100, maxVUs = 2, scheduling, onYield, onWait, execute } = {}) {
  let time = 0;
  const metrics = new Metrics();
  const starts = [];
  const controller = new AbortController();
  const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };
  const scheduler = await constantArrivalRate({ options: { rate, duration, maxVUs, scheduling }, metrics,
    started: 0, signal: controller.signal,
    execute: async (vu, index) => {
      metrics.iterationsStarted++;
      starts.push({ time, vu, index });
      await execute?.({ vu, index, time });
      metrics.iterations++;
    },
  }, {
    now: () => time,
    wait: async ms => {
      time += ms;
      await onWait?.({ time, controller });
      await flush();
    },
    yield: async () => {
      time += onYield?.({ time, starts, controller }) ?? 0;
      await flush();
    },
  });
  return { starts, metrics, scheduler, time };
}

test('arrival options infer executor, default cap, and reject incompatible configuration', () => {
  const options = normalizeOptions({ rate: 50, vus: 4 });
  assert.equal(options.executor, 'constant-arrival-rate');
  assert.equal(options.maxVUs, 4);
  assert.equal(options.duration, 10000);
  for (const invalid of [
    { executor: 'unknown' }, { rate: 0 }, { rate: NaN }, { rate: Infinity }, { rate: 1.5 },
    { rate: 1000001 }, { rate: 5, maxVUs: 0 }, { rate: 5, iterations: 2 },
    { executor: 'constant-arrival-rate' }, { executor: 'constant-vus', rate: 5 },
    { maxVUs: 5 },
  ]) assert.throws(() => normalizeOptions(invalid));
});

test('starts at fixed slots and keeps the full duration window', async () => {
  const { starts, metrics, scheduler, time } = await simulate();
  assert.deepEqual(starts.map(s => s.time), [0, 10, 20, 30, 40, 50, 60, 70, 80, 90]);
  assert.equal(time, 100);
  assert.equal(metrics.droppedIterations, 0);
  assert.equal(scheduler.plannedIterations, 10);
  assert.equal(scheduler.consideredIterations, 10);
});

test('fractional slot count schedules the last slot strictly before deadline', async () => {
  const { starts, scheduler } = await simulate({ rate: 3, duration: 500 });
  assert.equal(scheduler.plannedIterations, 2);
  assert.equal(starts.length, 2);
  assert.ok(starts.every(s => s.time < 500));
});

test('fractional timer waits recheck arrivals and preserve the full load window', async () => {
  for (const rate of [400, 300]) {
    let time = 0;
    const starts = [];
    const waits = [];
    const metrics = new Metrics();
    const controller = new AbortController();
    const scheduler = await constantArrivalRate({
      options: { rate, duration: 10, maxVUs: 2 },
      started: 0, signal: controller.signal, metrics,
      execute: async (vu, index) => { starts.push({ time, index }); },
    }, {
      now: () => time,
      timer: async (ms, value, { signal }) => {
        assert.equal(signal, controller.signal);
        waits.push(ms);
        time += ms;
      },
      yield: async () => { time += .25; },
    });
    // Sleep toward the deadline, then recheck. Never dispatch early, skip
    // a slot through upward rounding, or finish before the full load window.
    assert.equal(waits[0], Math.floor(1000 / rate - .25));
    assert.ok(waits.every(ms => Number.isInteger(ms) && ms >= 1));
    assert.deepEqual(starts.map(s => s.index), Array.from({ length: Math.ceil(rate / 100) }, (_, i) => i));
    assert.ok(starts.every(s => s.time >= s.index * 1000 / rate && s.time < (s.index + 1) * 1000 / rate));
    assert.ok(time >= 10);
    assert.equal(metrics.droppedIterations, 0);
    assert.equal(scheduler.consideredIterations, starts.length);
  }
});

test('missed slots are counted instead of replayed in a burst', async () => {
  const { starts, metrics, scheduler } = await simulate({ onYield: ({ starts }) => starts.length === 1 ? 75 : 0 });
  assert.deepEqual(starts.map(s => s.index), [0, 7, 8, 9]);
  assert.deepEqual(starts.map(s => s.time), [0, 75, 80, 90]);
  assert.equal(metrics.droppedIterations, 6);
  assert.deepEqual(scheduler.droppedByReason, { scheduler: 6, capacity: 0 });
  assert.ok(Math.abs(metrics.summary(1).scheduling_delay.max - 5) < 0.01);
});

test('precision scheduling uses coarse sleeps then yields without early starts', async () => {
  const sleeps = [];
  const result = await simulate({ rate: 100, duration: 30, scheduling: 'precision',
    onYield: () => .125, onWait: ({ time }) => sleeps.push(time) });
  assert.deepEqual(result.starts.map(s => s.time), [0, 10, 20]);
  assert.ok(sleeps.some(time => time > 8 && time < 10));
  assert.equal(result.metrics.droppedIterations, 0);
  const fast = await simulate({ rate: 2000, duration: 3, scheduling: 'precision', onYield: () => .125 });
  assert.deepEqual(fast.starts.map(s => s.time), [0, .5, 1, 1.5, 2, 2.5]);
  assert.equal(fast.metrics.droppedIterations, 0);
});

test('precision scheduling counts stalled slots and observes cancellation while yielding', async () => {
  const stalled = await simulate({ rate: 2000, duration: 5, scheduling: 'precision',
    onYield: ({ time }) => time === 0 ? 3.25 : .125 });
  assert.deepEqual(stalled.starts.map(s => s.index), [0, 6, 7, 8, 9]);
  assert.equal(stalled.metrics.droppedByReason.scheduler, 5);
  const cancelled = await simulate({ rate: 2000, duration: 5, scheduling: 'precision',
    onYield: ({ time, controller }) => { if (time >= .125) controller.abort(); return .125; } });
  assert.equal(cancelled.starts.length, 1);
  assert.equal(cancelled.metrics.droppedIterations, 0);
});

test('scheduling policy validates executor compatibility and defaults to timers', () => {
  assert.equal(normalizeOptions({ rate: 100 }).scheduling, 'timer');
  assert.equal(normalizeOptions({ rate: 100, scheduling: 'precision' }).scheduling, 'precision');
  for (const input of [{ rate: 100, scheduling: 'invalid' }, { iterations: 1, scheduling: 'precision' },
    { executor: 'ramping-vus', stages: [{ duration: 10, target: 1 }], scheduling: 'precision' }]) {
    assert.throws(() => normalizeOptions(input), /scheduling/);
  }
});

test('stall beyond deadline drops remaining slots and never starts work after deadline', async () => {
  const { starts, metrics, scheduler } = await simulate({ onYield: () => 150 });
  assert.equal(starts.length, 1);
  assert.equal(metrics.droppedIterations, 9);
  assert.equal(scheduler.consideredIterations, 10);
});

test('caps concurrent iterations, drops capacity slots, and reuses only released VUs', async () => {
  const pending = [];
  let active = 0, peak = 0;
  const { starts, metrics, scheduler } = await simulate({ rate: 10, duration: 1000, maxVUs: 2,
    execute: ({ time }) => new Promise(resolve => {
      active++;
      peak = Math.max(peak, active);
      pending.push({ end: time + 300, resolve: () => { active--; resolve(); } });
    }),
    onWait: ({ time }) => {
      for (const item of pending) if (!item.done && (item.end <= time || time >= 1000)) { item.done = true; item.resolve(); }
    },
  });
  assert.equal(peak, 2);
  assert.equal(scheduler.peakVUs, 2);
  assert.equal(metrics.droppedByReason.scheduler, 0);
  assert.equal(metrics.droppedByReason.capacity, 3);
  assert.equal(starts.length, 7);
  assert.ok(starts.every(s => s.vu >= 1 && s.vu <= 2));
  assert.equal(metrics.iterationsStarted + metrics.droppedIterations, scheduler.plannedIterations);
});

test('cancellation excludes future slots from drops and stops scheduling', async () => {
  const { starts, metrics, scheduler } = await simulate({ onWait: ({ controller }) => controller.abort() });
  assert.equal(starts.length, 1);
  assert.equal(metrics.droppedIterations, 0);
  assert.equal(scheduler.consideredIterations, 1);
});

test('arrival metrics support CI thresholds and reject missing delay observations', () => {
  const metrics = new Metrics();
  const rules = compileThresholds({ dropped_iterations: ['count==0'], scheduling_delay: ['p(99)<10'] });
  assert.equal(evaluateThresholds(rules, metrics.summary(1))[1].passed, false);
  metrics.schedulingDelay.record(1000000);
  metrics.droppedIterations = 1;
  const result = evaluateThresholds(rules, metrics.summary(1));
  assert.equal(result[0].passed, false);
  assert.equal(result[1].passed, true);
});
