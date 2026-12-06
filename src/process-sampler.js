import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { cpus, freemem } from 'node:os';
import { performance } from 'node:perf_hooks';
import { readFile } from 'node:fs/promises';
const execute = promisify(execFile);

export function parseProcessTable(text) {
  return text.trim().split('\n').filter(Boolean).map(line => {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)\s*$/.exec(line);
    if (!match) throw new Error('Unrecognized ps process table');
    const [, pid, ppid, rss, days = 0, hours = 0, minutes, seconds] = match;
    return { pid: Number(pid), ppid: Number(ppid), rss: Number(rss) * 1024,
      cpuSeconds: Number(days) * 86400 + Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds) };
  });
}

export function processTree(rows, root) {
  const ids = new Set([root]);
  let changed = true;
  while (changed) { changed = false; for (const row of rows) if (ids.has(row.ppid) && !ids.has(row.pid)) { ids.add(row.pid); changed = true; } }
  return rows.filter(row => ids.has(row.pid));
}

export async function processTable() {
  if (!['linux', 'darwin'].includes(process.platform)) throw new Error('Capacity calibration currently requires macOS/Linux and ps; ordinary browser runs remain platform-independent');
  const { stdout } = await execute('ps', ['-axo', 'pid=,ppid=,rss=,time='], { timeout: 3000, maxBuffer: 8 * 1024 ** 2, env: { ...process.env, LC_ALL: 'C' } });
  return parseProcessTable(stdout);
}

function hostCpu() {
  return cpus().reduce((result, cpu) => {
    result.idle += cpu.times.idle;
    result.total += Object.values(cpu.times).reduce((s, n) => s + n, 0);
    return result;
  }, { idle: 0, total: 0 });
}

export function parseAvailableMemory(text, system) {
  if (system === 'linux') {
    const match = /^MemAvailable:\s+(\d+)\s+kB$/m.exec(text);
    if (!match) throw new Error('MemAvailable is missing from /proc/meminfo');
    return { bytes: Number(match[1]) * 1024, method: 'Linux MemAvailable estimate' };
  }
  const pageSize = /page size of (\d+) bytes/.exec(text);
  const pages = ['free', 'inactive', 'speculative'].map(kind => new RegExp(`Pages ${kind}:\\s+(\\d+)`).exec(text));
  if (!pageSize || pages.some(page => !page)) throw new Error('Unrecognized vm_stat memory counters');
  return { bytes: pages.reduce((sum, page) => sum + Number(page[1]), 0) * Number(pageSize[1]),
    method: 'macOS estimate: free + inactive + speculative pages; reclaimability is not guaranteed' };
}

async function availableMemory() {
  if (process.platform === 'linux') return parseAvailableMemory(await readFile('/proc/meminfo', 'utf8'), 'linux');
  const { stdout } = await execute('vm_stat', [], { timeout: 3000, env: { ...process.env, LC_ALL: 'C' } });
  return parseAvailableMemory(stdout, 'darwin');
}

export function resourceSampler(pid, { onMemoryPressure, maximumRssBytes = Infinity, minimumAvailableMemoryBytes = 0 } = {}) {
  const previous = new Map();
  let timer, pending, error, samples = 0, peakTreeRssBytes = 0, cpuSeconds = 0;
  let minimumFreeBytes = freemem(), peakHostCpuFraction = 0, maximumSampleGapMs = 0;
  let minimumAvailableBytes = Infinity, availableMemoryMethod;
  let cpu = hostCpu(), started = performance.now(), last = started;
  async function sample() {
    try {
      const [table, memory] = await Promise.all([processTable(), availableMemory()]);
      const rows = processTree(table, pid);
      if (!rows.some(row => row.pid === pid)) throw new Error('Generator worker missing from process telemetry');
      const now = performance.now(), current = hostCpu();
      const total = current.total - cpu.total;
      if (total > 0) peakHostCpuFraction = Math.max(peakHostCpuFraction, 1 - (current.idle - cpu.idle) / total);
      cpu = current;
      minimumFreeBytes = Math.min(minimumFreeBytes, freemem());
      minimumAvailableBytes = Math.min(minimumAvailableBytes, memory.bytes);
      availableMemoryMethod = memory.method;
      maximumSampleGapMs = Math.max(maximumSampleGapMs, now - last); last = now;
      peakTreeRssBytes = Math.max(peakTreeRssBytes, rows.reduce((sum, row) => sum + row.rss, 0));
      for (const row of rows) {
        if (samples > 0) cpuSeconds += Math.max(0, row.cpuSeconds - (previous.get(row.pid) ?? 0));
        previous.set(row.pid, row.cpuSeconds);
      }
      samples++;
      if (peakTreeRssBytes > maximumRssBytes || minimumAvailableBytes < minimumAvailableMemoryBytes) onMemoryPressure?.();
    } catch (cause) { error = cause.message; }
  }
  return {
    async start() { await sample(); started = performance.now(); last = started;
      timer = setInterval(() => { if (!pending) pending = sample().finally(() => { pending = undefined; }); }, 500); },
    async stop() { clearInterval(timer); await pending; await sample();
      const seconds = Math.max(.001, (performance.now() - started) / 1000);
      return { samples, peakTreeRssBytes, cpuSeconds, cpuMeanCores: cpuSeconds / seconds,
        minimumFreeBytes, minimumAvailableBytes: Number.isFinite(minimumAvailableBytes) ? minimumAvailableBytes : null,
        availableMemoryMethod, peakHostCpuFraction, maximumSampleGapMs, error: error ?? null,
        scope: 'Sampled worker and live browser descendants, including warmup/startup/cleanup. RSS sums shared pages; short-lived processes can be missed. Host metrics include other applications. OS memory/CPU totals are not cgroup-quota aware.' };
    },
  };
}
