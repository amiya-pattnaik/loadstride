import { performance } from 'node:perf_hooks';
import { run } from '../src/index.js';
import { serve } from './process.js';
serve(async (action, settings) => {
  if (!['warmup', 'run'].includes(action)) throw new Error('Unknown generator action');
  const reference = [];
  const cpuStart = process.cpuUsage();
  const start = performance.now();
  const initialMemory = process.memoryUsage();
  let peakRss = initialMemory.rss, peakHeap = initialMemory.heapUsed;
  function sampleMemory() { const m = process.memoryUsage(); peakRss = Math.max(peakRss, m.rss); peakHeap = Math.max(peakHeap, m.heapUsed); }
  const sampler = setInterval(sampleMemory, 200);
  try {
    const report = await run({ options: action === 'warmup' ? { vus: 4, iterations: settings.warmupIterations, timeout: '5s' } : settings.options,
      default: async ({ http }) => {
        const began = settings.reference && action === 'run' ? performance.now() : 0;
        const response = await http.get(settings.url, { maxBodyBytes: 0 });
        if (settings.reference && action === 'run') {
          if (reference.length >= 10000) throw new Error('Accuracy reference collection exceeds 10000 samples');
          reference.push({ duration: response.duration, externalDuration: performance.now() - began,
            status: response.status, bytes: response.bytes, error: response.error });
        }
      } });
    sampleMemory();
    const elapsed = Math.max((performance.now() - start) / 1000, .000001);
    const cpu = process.cpuUsage(cpuStart);
    return { report, reference, resources: { pid: process.pid, duration: elapsed,
      baselineRss: initialMemory.rss, sampledPeakRss: peakRss, sampledPeakHeap: peakHeap,
      peakRssFromOS: process.resourceUsage().maxRSS * 1024,
      cpuSeconds: (cpu.user + cpu.system) / 1e6, cpuPercentOfOneCore: (cpu.user + cpu.system) / 1e6 / elapsed * 100 } };
  } finally { clearInterval(sampler); }
});
