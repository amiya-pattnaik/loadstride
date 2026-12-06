import { stageProfile } from './stages.js';
import { performance } from 'node:perf_hooks';
import { setTimeout as delay, setImmediate as yieldLoop } from 'node:timers/promises';

export async function constantVUs({ options, signal, started, execute }) {
  const deadline = options.duration === undefined ? Infinity : started + options.duration;
  let nextIteration = 0;
  async function worker(vu) {
    while (!signal.aborted && performance.now() < deadline) {
      if (options.iterations !== undefined && nextIteration >= options.iterations) break;
      await execute(vu, nextIteration++);
      await yieldLoop();
    }
  }
  await Promise.all(Array.from({ length: options.vus }, (_, i) => worker(i + 1)));
}

// Injected timing primitives let tests exercise missed deadlines without wall-clock races.
export async function constantArrivalRate({ options, signal, started, execute, metrics }, clock = {}) {
  const now = clock.now ?? (() => performance.now());
  const timer = clock.timer ?? delay;
  // Recheck the monotonic deadline after waking. Rounding up here deliberately
  // oversleeps fractional waits and can skip the following arrival slot.
  const wait = clock.wait ?? (ms => timer(Math.max(1, Math.floor(ms)), undefined, { signal }));
  const yieldControl = clock.yield ?? (() => yieldLoop());
  const interval = 1000 / options.rate;
  const profile = options.stages ? stageProfile(options.stages, options.startRate) : null;
  const planned = Math.ceil(profile ? profile.area : options.duration * options.rate / 1000);
  const dueAt = index => profile ? profile.timeForArea(index) : index * interval;
  const deadline = started + options.duration;
  const free = Array.from({ length: options.maxVUs }, (_, i) => options.maxVUs - i);
  const active = new Set();
  let slot = 0;
  let peak = 0;
  function drop(count, reason) {
    metrics.droppedIterations += count;
    metrics.droppedByReason[reason] += count;
  }
  try {
    while (slot < planned && !signal.aborted) {
      const current = now();
      if (current >= deadline) {
        drop(planned - slot, 'scheduler');
        slot = planned;
        break;
      }
      const due = started + dueAt(slot);
      if (current < due) {
        const remaining = due - current;
        // Precision mode trades idle time for repeated event-loop turns near
        // the deadline. Keep I/O/cancellation responsive and never dispatch early.
        if (options.scheduling === 'precision' && remaining <= 2) await yieldControl();
        else await wait(options.scheduling === 'precision' ? remaining - 1 : remaining);
        continue;
      }
      // Retain only the latest due slot. Older slots are never replayed.
      let latest = Math.min(planned - 1, Math.floor(profile ? profile.areaAt(current - started) : (current - started) / interval));
      if (latest > slot && dueAt(latest) > current - started) latest--; // Zero-rate plateau boundary.
      if (latest > slot) {
        drop(latest - slot, 'scheduler');
        slot = latest;
      }
      const index = slot++;
      if (!free.length) drop(1, 'capacity');
      else {
        const vu = free.pop();
        metrics.schedulingDelay.record(Math.max(1, Math.round((current - (started + dueAt(index))) * 1e6)));
        // Promise cleanup runs in a microtask, after the task has been added to active.
        const task = Promise.resolve(execute(vu, index)).finally(() => {
          active.delete(task);
          free.push(vu);
        });
        active.add(task);
        peak = Math.max(peak, active.size);
      }
      await yieldControl();
    }
    // Keep the configured load window intact, even when its last slot starts early.
    while (!signal.aborted) {
      const remaining = deadline - now();
      if (remaining <= 0) break;
      await wait(remaining);
    }
  } catch (error) {
    if (!signal.aborted) throw error;
  } finally {
    await Promise.all(active);
  }
  return { plannedIterations: planned, consideredIterations: slot, peakVUs: peak,
    droppedByReason: { ...metrics.droppedByReason } };
}


export async function rampingVUs({ options, signal, started, execute }, clock = {}) {
  const now = clock.now ?? (() => performance.now());
  const wait = clock.wait ?? (ms => delay(Math.max(1, Math.ceil(ms)), undefined, { signal }));
  const yieldControl = clock.yield ?? (() => yieldLoop());
  const profile = stageProfile(options.stages, options.startVUs);
  const deadline = started + options.duration;
  const active = new Map();
  let nextIteration = 0;
  const target = () => Math.round(profile.valueAt(now() - started));
  async function worker(vu) {
    while (!signal.aborted && now() < deadline && vu <= target()) {
      await execute(vu, nextIteration++);
      await yieldControl();
    }
  }
  try {
    while (!signal.aborted && now() < deadline) {
      const desired = target();
      for (let vu = 1; vu <= desired; vu++) {
        if (!active.has(vu)) {
          const task = worker(vu).finally(() => active.delete(vu));
          active.set(vu, task);
        }
      }
      await wait(Math.min(20, deadline - now()));
    }
  } catch (error) {
    if (!signal.aborted) throw error;
  } finally { await Promise.all(active.values()); }
}
