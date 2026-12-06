import { createServer } from 'node:http';
import { once } from 'node:events';
import { performance, monitorEventLoopDelay } from 'node:perf_hooks';
import { serve } from './process.js';
let server, config, payload, received = 0, completed = 0, failed = 0, aborted = 0, active = 0, peakActive = 0;
let started, cpuStart, loopStart, peakRss, peakHeap;
const lag = monitorEventLoopDelay({ resolution: 20 });
const timers = new Set();
const memory = () => { const usage = process.memoryUsage(); peakRss = Math.max(peakRss ?? 0, usage.rss); peakHeap = Math.max(peakHeap ?? 0, usage.heapUsed); };
const sampler = setInterval(memory, 200);
sampler.unref();
function reset() {
  if (active) throw new Error('Cannot reset target while requests are active');
  received = completed = failed = aborted = peakActive = 0;
  lag.reset(); started = performance.now(); cpuStart = process.cpuUsage(); loopStart = performance.eventLoopUtilization();
  peakRss = peakHeap = 0; memory();
}
function stats() {
  memory(); const elapsed = Math.max((performance.now() - started) / 1000, .000001);
  const cpu = process.cpuUsage(cpuStart);
  return { pid: process.pid, received, completed, failed, aborted, active, peakActive, payloadBytes: completed * config.payloadBytes,
    duration: elapsed, peakRss, peakHeap, cpuSeconds: (cpu.user + cpu.system) / 1e6,
    cpuPercentOfOneCore: (cpu.user + cpu.system) / 1e6 / elapsed * 100,
    eventLoopUtilization: performance.eventLoopUtilization(loopStart).utilization,
    eventLoopDelayP99: lag.count ? lag.percentile(99) / 1e6 : 0 };
}
function later(ms, callback, requestTimers) {
  const timer = setTimeout(() => { timers.delete(timer); requestTimers.delete(timer); callback(); }, ms);
  timers.add(timer); requestTimers.add(timer);
}
serve(async (action, settings) => {
  if (action === 'start') {
    server = createServer((req, res) => {
      const index = ++received; active++; peakActive = Math.max(peakActive, active);
      const failure = config.failureEvery > 0 && index % config.failureEvery === 0;
      const requestTimers = new Set();
      res.once('finish', () => { completed++; if (failure) failed++; });
      res.once('close', () => {
        active--; if (!res.writableFinished) aborted++;
        for (const timer of requestTimers) { clearTimeout(timer); timers.delete(timer); }
      });
      const respond = () => {
        res.writeHead(failure ? 500 : 200, { 'content-type': 'application/octet-stream', 'content-length': payload.length,
          'x-loadstride-hold-ms': config.delayMs + config.bodyDelayMs });
        if (config.bodyDelayMs) {
          const split = Math.floor(payload.length / 2);
          if (split) res.write(payload.subarray(0, split)); else res.flushHeaders();
          later(config.bodyDelayMs, () => res.end(payload.subarray(split)), requestTimers);
        } else res.end(payload);
      };
      if (config.delayMs) later(config.delayMs, respond, requestTimers); else respond();
    });
    server.listen(0, '127.0.0.1'); await once(server, 'listening'); lag.enable();
    return { url: `http://127.0.0.1:${server.address().port}`, pid: process.pid };
  }
  if (action === 'configure') {
    for (const field of ['delayMs', 'bodyDelayMs', 'payloadBytes', 'failureEvery']) {
      if (!Number.isSafeInteger(settings[field]) || settings[field] < 0) throw new Error(`Invalid target ${field}`);
    }
    if (settings.payloadBytes < 1 || settings.payloadBytes > 1048576 || settings.delayMs + settings.bodyDelayMs > 10000) throw new Error('Target configuration exceeds supported limits');
    config = settings; payload = Buffer.alloc(settings.payloadBytes, 'x'); reset(); return config;
  }
  if (action === 'reset') { reset(); return true; }
  if (action === 'stats') return stats();
  throw new Error(`Unknown target action: ${action}`);
});
process.on('SIGTERM', () => {
  for (const timer of timers) clearTimeout(timer);
  clearInterval(sampler); lag.disable();
  server?.close(); server?.closeAllConnections(); process.exit();
});
