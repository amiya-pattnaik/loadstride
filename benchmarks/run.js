#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { parseArgs } from 'node:util';
import { mkdir, readFile, writeFile, readdir } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { cpus, platform, arch, release, totalmem, availableParallelism } from 'node:os';
import { execFileSync } from 'node:child_process';
import { duration } from '../src/options.js';
import { startProcess } from './process.js';
import { assessAccuracy, assessCapacity, capacitySummary, sustainableCriteria } from './analysis.js';
import { benchmarkBanner, benchmarkRunReport, benchmarkSummary } from './console.js';
import { benchmarkHtml } from './report.js';

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    help: { type: 'boolean', short: 'h' }, duration: { type: 'string' }, rates: { type: 'string' },
    repeats: { type: 'string' }, 'max-vus': { type: 'string' }, delay: { type: 'string' }, payload: { type: 'string' }, out: { type: 'string' },
    scheduling: { type: 'string' },
  } });
  if (values.help) {
    console.log('Capacity supports --scheduling timer|precision (precision is experimental and can use a full CPU core).');
    console.log(`loadstride benchmark\n\n  npm run bench:accuracy\n  npm run bench:capacity -- --rates 100,500,1000,2000 --duration 2s --repeats 2\n                          --max-vus 256 --delay 0 --payload 1024 --out reports/benchmarks/custom\n\nAccuracy exits 1 for failed checks; capacity exits 1 only for accounting failures.\nEach command writes JSON and HTML into a new directory. .env is not loaded.`);
  } else {
    let target, worker, interrupted = false;
    const stop = () => { interrupted = true; void worker?.stop(); void target?.stop(); };
    process.once('SIGINT', stop); process.once('SIGTERM', stop);
    try {
      const kind = positionals[0];
      if (positionals.length !== 1 || !['accuracy', 'capacity'].includes(kind)) throw new Error('Choose accuracy or capacity (see --help)');
      const integer = (value, fallback, min, max, name) => {
        const parsed = value === undefined ? fallback : Number(value);
        if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) throw new Error(`${name} must be an integer between ${min} and ${max}`);
        return parsed;
      };
      if (kind === 'accuracy' && ['duration', 'rates', 'repeats', 'max-vus', 'delay', 'payload', 'scheduling'].some(key => values[key] !== undefined)) throw new Error('Accuracy uses fixed fixtures; only --out is configurable');
      const scheduling = values.scheduling ?? 'timer';
      if (!['timer', 'precision'].includes(scheduling)) throw new Error('scheduling must be timer or precision');
      const elapsed = duration(values.duration ?? '2s');
      if (elapsed < 100 || elapsed > 60000) throw new Error('Benchmark duration must be 100ms to 60s per capacity run');
      const repeats = integer(values.repeats, 2, 1, 10, 'repeats');
      const maxVUs = integer(values['max-vus'], 256, 1, 100000, 'max-vus');
      const payloadBytes = integer(values.payload, 1024, 1, 1048576, 'payload');
      const delayMs = integer(values.delay, 0, 0, 1000, 'delay');
      const rates = (values.rates ?? '100,500,1000,2000').split(',').map(rate => integer(rate, undefined, 1, 1000000, 'rate'));
      if (rates.length > 20 || new Set(rates).size !== rates.length) throw new Error('rates must contain 1 to 20 unique integers');
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const out = resolve(values.out ?? `reports/benchmarks/${kind}-${stamp}`);
      await mkdir(dirname(out), { recursive: true });
      await mkdir(out); // Refuse to overwrite a previous benchmark directory.
      const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
      let revision = null;
      try { revision = execFileSync('git', ['rev-parse', '--verify', 'HEAD'], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch {}
      const sourceHash = createHash('sha256');
      for (const folder of ['src', 'bin', 'benchmarks']) {
        for (const file of (await readdir(new URL(`../${folder}/`, import.meta.url))).filter(file => file.endsWith('.js')).sort()) {
          sourceHash.update(`${folder}/${file}\0`); sourceHash.update(await readFile(new URL(`../${folder}/${file}`, import.meta.url)));
        }
      }
      sourceHash.update(JSON.stringify(pkg));
      const environment = { sourceSha256: sourceHash.digest('hex'), node: process.version, loadstrideVersion: pkg.version, revision, platform: platform(), release: release(), arch: arch(),
        cpuModel: cpus()[0]?.model, logicalCpus: cpus().length, availableParallelism: availableParallelism(), totalMemoryBytes: totalmem() };
      const suite = { version: 1, kind, generatedAt: new Date().toISOString(), environment,
        methodology: { target: 'separate local Node.js process', generator: 'separate Node.js process per run',
          transport: 'native fetch, automatic connection pooling, loopback HTTP, no compression',
          captureBodyBytes: 0, warmupIterations: 20, memorySampleIntervalMs: 200,
          percentileConvention: 'HDR rounded rank: max(1, round(percent / 100 * count))',
          percentileSource: 'https://github.com/HdrHistogram/HdrHistogram_c/blob/main/src/hdr_histogram.c',
          latencyTolerance: 'max(0.05ms, 0.2% of exact sample percentile)', latencyFloorToleranceMs: 3,
          wrapperOverheadToleranceMs: 25, criteria: kind === 'capacity' ? sustainableCriteria : undefined }, results: [] };
      const fixtures = kind === 'accuracy' ? [
        { name: 'delayed-response', iterations: 100, vus: 4, delayMs: 10, bodyDelayMs: 0, payloadBytes: 1024, failureEvery: 0 },
        { name: 'streamed-body-delay', iterations: 60, vus: 3, delayMs: 5, bodyDelayMs: 35, payloadBytes: 4096, failureEvery: 0 },
        { name: 'known-status-failures', iterations: 40, vus: 2, delayMs: 5, bodyDelayMs: 0, payloadBytes: 64, failureEvery: 5 },
      ] : rates.flatMap(rate => Array.from({ length: repeats }, (_, i) => ({ name: `arrival-${rate}`, repeat: i + 1,
        rate, maxVUs, scheduling, durationMs: elapsed, delayMs, bodyDelayMs: 0, payloadBytes, failureEvery: 0 })));
      console.log(benchmarkBanner(kind, fixtures, out));
      target = startProcess(new URL('./target.js', import.meta.url));
      const address = await target.call('start');
      for (const fixture of fixtures) {
        if (interrupted) throw new Error('Benchmark interrupted');
        console.log(`loadstride benchmark • ${fixture.name}${fixture.repeat ? ` • repeat ${fixture.repeat}/${repeats}` : ''}`);
        await target.call('configure', { delayMs: fixture.delayMs, bodyDelayMs: fixture.bodyDelayMs,
          payloadBytes: fixture.payloadBytes, failureEvery: fixture.failureEvery });
        worker = startProcess(new URL('./worker.js', import.meta.url));
        try {
          await worker.call('warmup', { url: address.url, warmupIterations: suite.methodology.warmupIterations });
          await target.call('reset');
          const options = kind === 'accuracy' ? { vus: fixture.vus, iterations: fixture.iterations, timeout: '5s' }
            : { rate: fixture.rate, maxVUs: fixture.maxVUs, scheduling: fixture.scheduling, duration: fixture.durationMs, timeout: '5s', gracefulStop: '5s' };
          const generator = await worker.call('run', { url: address.url, options, reference: kind === 'accuracy' }, Math.max(30000, elapsed + 15000));
          const targetStats = await target.call('stats');
          const assessment = kind === 'accuracy' ? assessAccuracy(generator.report, targetStats, generator.reference, fixture)
            : assessCapacity(generator.report, targetStats, fixture);
          const record = { name: fixture.name, repeat: fixture.repeat ?? 1, config: fixture, generator, target: targetStats, assessment };
          suite.results.push(record);
          console.log(benchmarkRunReport(record, kind));
          await writeFile(resolve(out, 'partial.json'), JSON.stringify(suite, null, 2) + '\n');
        } finally { await worker.stop(); worker = undefined; }
      }
      suite.passed = suite.results.every(r => kind === 'accuracy' ? r.assessment.passed : r.assessment.accounting.passed);
      if (kind === 'capacity') suite.summary = capacitySummary(suite.results);
      await writeFile(resolve(out, 'report.json'), JSON.stringify(suite, null, 2) + '\n');
      await writeFile(resolve(out, 'report.html'), benchmarkHtml(suite));
      console.log(benchmarkSummary(suite, out));
      process.exitCode = suite.passed ? 0 : 1;
    } catch (error) { console.error(`loadstride benchmark: ${error.message}`); process.exitCode = interrupted ? 130 : 2; }
    finally { await worker?.stop(); await target?.stop(); process.removeListener('SIGINT', stop); process.removeListener('SIGTERM', stop); }
  }

}
main().catch(error => { console.error(`loadstride benchmark: ${error.message}`); process.exitCode = 2; });
