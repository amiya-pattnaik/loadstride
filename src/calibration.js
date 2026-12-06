import { fork } from 'node:child_process';
import { once } from 'node:events';
import { readFile, writeFile, mkdir, mkdtemp } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { availableParallelism, totalmem, cpus, platform, arch } from 'node:os';
import { duration } from './options.js';
import { htmlReport } from './report.js';
import { processTable, processTree, resourceSampler } from './process-sampler.js';
import { assessCalibration, summarizeCalibration, capacityCriteria } from './capacity-model.js';

export function calibrationSettings({ levels = [1, 5, 10, 20, 30], duration: time = '10s', warmup = '2s', repeats = 2 } = {}) {
  if (!Array.isArray(levels) || levels.length < 1 || levels.length > 12 || levels.some((v, i) => !Number.isSafeInteger(v) || v < 1 || v > 100000 || (i && v <= levels[i - 1]))) throw new Error('VU steps must be 1–12 strictly increasing integers from 1 to 100000');
  if (!Number.isSafeInteger(repeats) || repeats < 1 || repeats > 5) throw new Error('Calibration repeats must be 1–5');
  const durationMs = duration(time), warmupMs = warmup === 0 || warmup === '0' ? 0 : duration(warmup);
  if (durationMs > 60000 || warmupMs > 30000) throw new Error('Calibration step duration must be <=60s and warmup <=30s');
  return { levels, durationMs, warmupMs, repeats };
}

async function trial(settings, signal) {
  const child = fork(fileURLToPath(new URL('./calibration-worker.js', import.meta.url)), [], {
    execArgv: [], stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  });
  const closed = once(child, 'close').catch(() => {});
  let sampler, profile, timeout, forced, terminating = false, settled = false, measurePending, starting;
  let memoryPressure = false;
  let stderr = '';
  child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-2000); });
  const send = message => { if (child.connected) child.send(message, () => {}); };
  const cancel = () => {
    if (terminating) return;
    terminating = true; send({ action: 'cancel' });
    forced = setTimeout(async () => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      // Kill only live descendants of this still-owned worker if cooperative cleanup stalls.
      try {
        const children = processTree(await processTable(), child.pid).filter(row => row.pid !== child.pid);
        if (child.exitCode !== null || child.signalCode !== null) return;
        for (const row of children.reverse()) { try { process.kill(row.pid, 'SIGKILL'); } catch {} }
      } catch {}
      child.kill('SIGKILL');
    }, 5000);
  };
  let resolveResult;
  const result = new Promise(resolve => { resolveResult = resolve; });
  const finish = value => { if (!settled) { settled = true; resolveResult(value); } };
  child.on('error', error => finish({ error: error.message }));
  child.on('exit', (code, exitSignal) => finish({ error: `Calibration worker exited (${code ?? exitSignal}) ${stderr}` }));
  child.on('message', message => {
    if (message.ready && !measurePending) {
      measurePending = Promise.resolve().then(() => {
        if (signal?.aborted || terminating || settled) { cancel(); finish({ error: memoryPressure ? 'Memory headroom limit reached' : 'Interrupted before measurement' }); return; }
        send({ action: 'measure' });
      }).catch(error => finish({ error: error.message }));
    } else if (message.report || message.error) finish(memoryPressure ? { ...message, error: 'Memory headroom limit reached; calibration stopped' } : message);
  });
  const abort = () => cancel();
  signal?.addEventListener('abort', abort, { once: true });
  timeout = setTimeout(() => { finish({ error: 'Calibration trial timed out' }); cancel(); }, settings.durationMs + settings.warmupMs + 2 * (settings.timeoutMs ?? 10000) + 30000);
  sampler = resourceSampler(child.pid, { maximumRssBytes: settings.maximumRssBytes,
    minimumAvailableMemoryBytes: capacityCriteria.minimumAvailableBytes,
    onMemoryPressure: () => { memoryPressure = true; cancel(); } });
  starting = sampler.start().then(() => {
    if (!terminating && !settled) send({ action: 'initialize', settings });
    else finish({ error: memoryPressure ? 'Memory headroom limit reached before warmup' : 'Interrupted before warmup' });
  }).catch(error => finish({ error: error.message }));
  if (signal?.aborted) cancel();
  try {
    const value = await result;
    await starting;
    await measurePending;
    profile = sampler ? await sampler.stop() : null;
    return { ...value, resources: profile };
  } finally {
    clearTimeout(timeout); signal?.removeEventListener('abort', abort);
    send({ action: 'shutdown' });
    // Normal results have already closed browser contexts. Unexpected/stalled exits
    // retain a bounded cleanup path instead of leaving a calibration worker alive.
    if (child.exitCode === null && child.signalCode === null && !terminating) cancel();
    await closed;
    clearTimeout(forced);
  }
}

const escape = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export function calibrationHtml(suite) {
  const summary = suite.summary;
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>LoadStride browser calibration</title>
<style>body{font:16px/1.6 system-ui;background:#101720;color:#e4ebf6;margin:0}main{max-width:1100px;margin:auto;padding:32px 20px}section{background:#182230;border-radius:14px;padding:20px;margin:20px 0}a{color:#99c5ff}table{width:100%;border-collapse:collapse}th,td{padding:10px;text-align:left;border-bottom:1px solid #3a4658}.scroll{overflow:auto}code{overflow-wrap:anywhere}p{max-width:85ch}</style><main><h1>LoadStride · Browser capacity calibration</h1>
<p>Highest observed passing level with resource headroom: <strong>${summary.highestObservedPassingVUs} VUs</strong>. This applies only to this workload, host and settings. Higher levels are not validated.</p>
<p>${escape(suite.hardware.cpuModel)} · ${suite.hardware.logicalCpus} available logical CPUs · ${(suite.hardware.totalMemoryBytes / 1024 ** 3).toFixed(1)} GiB OS RAM · ${escape(suite.hardware.platform)} / ${escape(suite.hardware.node)}</p>
<section><h2>Measured levels</h2><div class="scroll"><table><thead><tr><th>VUs</th><th>Repeats</th><th>Passed</th><th>CPU cores (mean)</th><th>Peak summed RSS (MiB)</th><th>Failed checks</th></tr></thead><tbody>${summary.rows.map(row => `<tr><td>${row.vus}</td><td>${row.repeats}</td><td>${row.passed ? 'Yes' : 'No'}</td><td>${row.medianCpuCores.toFixed(2)}</td><td>${(row.medianPeakRssBytes / 1024 ** 2).toFixed(0)}</td><td>${escape(row.reasons.join(', ') || '—')}</td></tr>`).join('')}</tbody></table></div></section>
<section><h2>Each repetition</h2><ul>${suite.runs.map(run => `<li>${run.vus} VUs, repetition ${run.repeat}: ${run.directory ? `<a href="${run.directory}/report.html">HTML</a> · <a href="${run.directory}/report.json">JSON</a>` : escape(run.error || 'No completed report')}</li>`).join('')}</ul></section>
<section><h2>Hardware projections</h2><p>${escape(summary.modelNote)}</p>${summary.model ? `<p>CPU R²: ${summary.model.cpu.rSquared.toFixed(3)}; RSS R²: ${summary.model.memory.rSquared.toFixed(3)}. Use <code>loadstride capacity calibration.json --cpus 16 --memory-gb 32</code> for an explicitly unvalidated resource-budget estimate.</p>` : ''}</section>
<section><h2>Interpretation and limits</h2><p>CPU/RSS include the generator worker and sampled live browser descendants, including warmup, launch and cleanup. RSS can count shared pages multiple times, and short-lived processes may be missed. Host CPU/free-memory metrics include other applications and a colocated target. OS totals do not account for container quotas. Warmup runs, hooks and measurements execute the workload repeatedly; use test data that tolerates repetition.</p><p>Failures can come from the target, script or generator. A passing short run does not establish long-duration stability. Keep an independently monitored target on another machine for capacity claims. No requests-per-second, company-size or cross-machine guarantees are inferred.</p></section></main></html>`;
}

export async function calibrateBrowser(script, settings = {}, { signal, onTrial } = {}) {
  const config = calibrationSettings(settings);
  const path = resolve(script), source = await readFile(path);
  await processTable(); // Fail before traffic if process-tree telemetry is unavailable.
  const overrides = settings.overrides ?? {};
  const ceiling = overrides.browser?.maxVUs ?? config.levels.at(-1);
  if (!Number.isSafeInteger(ceiling) || ceiling < config.levels.at(-1) || ceiling > 100000) throw new Error('Browser ceiling must cover all calibration VU steps and be <=100000');
  const hardware = { logicalCpus: availableParallelism(), hostLogicalCpus: cpus().length, totalMemoryBytes: totalmem(),
    cpuModel: cpus()[0]?.model ?? 'unknown', platform: platform(), architecture: arch(), node: process.version };
  const root = resolve(settings.reportDirectory ?? 'reports/calibration');
  await mkdir(root, { recursive: true });
  const directory = await mkdtemp(join(root, `calibration-${new Date().toISOString().replace(/[:.]/g, '-')}-`));
  const suite = { kind: 'loadstride-calibration', version: 1, createdAt: new Date().toISOString(),
    script: path, scriptSha256: createHash('sha256').update(source).digest('hex'), hardware, config,
    criteria: capacityCriteria, runs: [], interrupted: false };
  outer: for (const vus of config.levels) {
    for (let repeat = 1; repeat <= config.repeats; repeat++) {
      if (signal?.aborted) { suite.interrupted = true; break outer; }
      onTrial?.({ vus, repeat, phase: 'starting' });
      const result = await trial({ script: path, overrides, ceiling, vus, durationMs: config.durationMs,
        warmupMs: config.warmupMs, maximumRssBytes: hardware.totalMemoryBytes * capacityCriteria.maximumRssFraction,
        timeoutMs: overrides.timeout ? duration(overrides.timeout) : 10000 }, signal);
      const record = { vus, repeat, resources: result.resources, error: result.error ?? null };
      if (result.report) {
        record.browser = result.report.options.browser;
        record.assessment = assessCalibration(result.report, result.resources, hardware);
        record.directory = `runs/vus-${vus}-repeat-${repeat}`;
        const folder = join(directory, record.directory);
        await mkdir(folder, { recursive: true });
        await writeFile(join(folder, 'report.json'), JSON.stringify(result.report, null, 2) + '\n');
        await writeFile(join(folder, 'report.html'), htmlReport(result.report, { title: `Calibration: ${vus} VUs, repetition ${repeat}` }));
      }
      suite.runs.push(record);
      suite.interrupted = Boolean(signal?.aborted);
      onTrial?.({ vus, repeat, phase: 'finished', passed: record.assessment?.passed ?? false });
      if (suite.interrupted || !record.assessment?.passed) break outer;
    }
  }
  suite.summary = summarizeCalibration(suite.runs, config);
  const json = join(directory, 'calibration.json'), html = join(directory, 'calibration.html');
  await writeFile(json, JSON.stringify(suite, null, 2) + '\n');
  await writeFile(html, calibrationHtml(suite));
  return { suite, directory, json, html };
}
