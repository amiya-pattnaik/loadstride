import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { run } from '../src/index.js';
import { normalizeOptions } from '../src/options.js';
import { Metrics } from '../src/metrics.js';
import { progressSampler, progressRenderer } from '../src/progress.js';

function stream(isTTY = false, columns = 120) {
  const chunks = [];
  return { isTTY, columns, write: value => chunks.push(value), chunks };
}

test('progress snapshots distinguish stage targets, active users, and drain', () => {
  const metrics = new Metrics();
  metrics.requests = 20;
  metrics.failed = 2;
  metrics.droppedIterations = 4;
  const options = normalizeOptions({ executor: 'ramping-arrival-rate', startRate: 0,
    maxVUs: 20, stages: [{ duration: '1s', target: 100 }, { duration: '1s', target: 0 }] });
  const sample = progressSampler(options, metrics);
  const half = sample({ elapsed: 0.5, activeVUs: 3, phase: 'running' });
  assert.equal(half.targetRate, 50);
  assert.equal(half.activeVUs, 3);
  assert.equal(half.targetVUs, null);
  assert.equal(half.stage, 1);
  assert.equal(half.totalStages, 2);
  assert.equal(half.progress, 0.25);
  assert.equal(half.failedRequests, 2);
  assert.equal(half.droppedIterations, 4);
  const drain = sample({ elapsed: 2.1, activeVUs: 1, phase: 'running' });
  assert.equal(drain.phase, 'draining');
  assert.equal(drain.targetRate, 0);
  assert.equal(drain.progress, 1);
  assert.equal(drain.stage, null);
  const fixed = progressSampler(normalizeOptions({ iterations: 10 }), metrics);
  metrics.iterationsStarted = 5;
  assert.equal(fixed({ elapsed: 1, activeVUs: 1, phase: 'running' }).progress, 0.5);
});

test('renderer is quiet in piped auto mode, uses recent-window rate in plain mode, and clears TTY', () => {
  const sample = progressSampler(normalizeOptions({ duration: '2s' }), new Metrics());
  const first = sample({ elapsed: 0, activeVUs: 0, phase: 'running' });
  const next = { ...first, elapsed: 1, requests: 10, progress: 0.5, activeVUs: 1 };
  const pipe = stream();
  const auto = progressRenderer({ stream: pipe });
  auto.update(first); auto.stop();
  assert.equal(auto.enabled, false);
  assert.equal(pipe.chunks.length, 0);
  const plain = progressRenderer({ stream: pipe, mode: 'plain' });
  plain.update(first); plain.update(next); plain.stop();
  assert.match(pipe.chunks[1], /req 10 @10.0\/s/);
  assert.ok(pipe.chunks.every(chunk => chunk.endsWith('\n') && !chunk.includes('\u001b')));
  const tty = stream(true, 80);
  const interactive = progressRenderer({ stream: tty });
  interactive.update(next); interactive.stop();
  assert.match(tty.chunks[0], /^\r\u001b\[2K/);
  assert.ok(tty.chunks[0].slice(5).length <= 79);
  assert.equal(tty.chunks[1], '\r\u001b[2K');
  assert.equal(progressRenderer({ stream: tty, mode: 'off' }).enabled, false);
  assert.throws(() => progressRenderer({ mode: 'invalid' }), /progress/);
});

test('engine emits setup, active-load, drain, teardown, and final snapshots with matching counts', async () => {
  const snapshots = [];
  const report = await run({ options: { vus: 2, duration: '150ms', gracefulStop: '500ms' },
    setup: () => ({ ok: true }), teardown: () => {},
    default: async ({ sleep }) => sleep(0.25),
  }, {}, { onProgress: snapshot => snapshots.push(snapshot), progressInterval: 100 });
  assert.equal(report.passed, true);
  assert.equal(snapshots[0].phase, 'setup');
  assert.ok(snapshots.some(s => s.phase === 'running' && s.activeVUs === 2));
  assert.ok(snapshots.some(s => s.phase === 'draining' && s.activeVUs === 2));
  assert.equal(snapshots.at(-2).phase, 'teardown');
  assert.equal(snapshots.at(-1).phase, 'finished');
  assert.equal(snapshots.at(-1).activeVUs, 0);
  assert.equal(snapshots.at(-1).iterationsCompleted, report.metrics.iterations.count);
  assert.equal(snapshots.at(-1).progress, 1);
});

test('cancellation emits interruption and stops the progress timer', async () => {
  const controller = new AbortController();
  const snapshots = [];
  const timer = setTimeout(() => controller.abort(), 120);
  try {
    const report = await run({ options: { duration: '1s' }, default: async ({ sleep }) => sleep(10) }, {}, {
      signal: controller.signal, progressInterval: 100, onProgress: snapshot => snapshots.push(snapshot),
    });
    assert.equal(report.interrupted, true);
    assert.equal(snapshots.at(-1).phase, 'interrupted');
    const count = snapshots.length;
    await new Promise(resolve => setTimeout(resolve, 120));
    assert.equal(snapshots.length, count);
  } finally { clearTimeout(timer); }
});

test('observer exceptions abort cooperative work and surface as runtime errors', async () => {
  await assert.rejects(run({ options: { duration: '1s' }, default: async ({ sleep }) => sleep(10) }, {}, {
    progressInterval: 100, onProgress: snapshot => { if (snapshot.activeVUs > 0) throw Error('observer failed'); },
  }), /observer failed/);
  await assert.rejects(run(() => {}, {}, { onProgress: true }), /onProgress/);
  await assert.rejects(run(() => {}, {}, { progressInterval: 0 }), /progressInterval/);
});

test('CLI piped output supports auto, plain, off, env configuration, and invalid mode', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'loadstride-progress-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, 'test.mjs'), `export const options = { duration: '150ms' }; export default async ({sleep}) => sleep(0.01);`);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('LOADSTRIDE_')));
  async function cli(mode, extraEnv = {}) {
    const args = [fileURLToPath(new URL('../bin/loadstride.js', import.meta.url)), 'run', 'test.mjs', '--no-env'];
    if (mode) args.push('--progress', mode);
    const child = spawn(process.execPath, args, { cwd: dir, env: { ...env, ...extraEnv } });
    let stderr = '', stdout = '';
    child.stderr.on('data', chunk => stderr += chunk);
    child.stdout.on('data', chunk => stdout += chunk);
    const [code] = await once(child, 'close');
    return { code, stderr, stdout };
  }
  const auto = await cli();
  assert.equal(auto.code, 0);
  assert.equal(auto.stderr, '');
  const plain = await cli('plain');
  assert.equal(plain.code, 0);
  assert.match(plain.stderr, /loadstride running/);
  assert.match(plain.stderr, /loadstride finished/);
  assert.doesNotMatch(plain.stderr, /\u001b/);
  assert.match(plain.stdout, /PASS/);
  assert.equal((await cli('off', { LOADSTRIDE_PROGRESS: 'plain' })).stderr, '');
  assert.match((await cli(undefined, { LOADSTRIDE_PROGRESS: 'plain' })).stderr, /loadstride running/);
  assert.equal((await cli('invalid')).code, 2);
});
