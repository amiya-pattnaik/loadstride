import { stageProfile } from './stages.js';

export function progressSampler(options, metrics) {
  const arrival = options.executor.endsWith('arrival-rate');
  const profile = options.stages ? stageProfile(options.stages, arrival ? options.startRate : options.startVUs) : null;
  return ({ elapsed, activeVUs, phase }) => {
    const elapsedMs = elapsed * 1000;
    const draining = phase === 'running' && options.duration !== undefined && elapsedMs >= options.duration;
    const load = profile ? profile.valueAt(elapsedMs) : arrival ? options.rate : options.vus;
    const stageIndex = profile?.segments.findIndex(s => elapsedMs < s.end);
    return {
      phase: draining ? 'draining' : phase, elapsed, duration: options.duration === undefined ? null : options.duration / 1000,
      progress: options.duration !== undefined ? Math.min(1, elapsedMs / options.duration)
        : Math.min(1, metrics.iterationsStarted / options.iterations),
      activeVUs, targetVUs: arrival ? null : draining ? 0 : Math.round(load),
      targetRate: arrival ? draining ? 0 : load : null,
      stage: stageIndex !== undefined && stageIndex >= 0 ? stageIndex + 1 : null,
      totalStages: options.stages?.length ?? 0,
      requests: options.engine === 'browser' ? metrics.custom.values.get('browser_reqs').count : metrics.requests,
      failedRequests: options.engine === 'browser' ? metrics.custom.values.get('browser_req_failed').passed : metrics.failed,
      failedChecks: metrics.checks.failed, iterationErrors: metrics.iterationErrors,
      iterationsStarted: metrics.iterationsStarted, iterationsCompleted: metrics.iterations,
      totalIterations: options.iterations ?? null, droppedIterations: metrics.droppedIterations,
    };
  };
}

export function progressRenderer({ stream = process.stderr, mode = 'auto' } = {}) {
  if (!['auto', 'plain', 'off'].includes(mode)) throw new Error('progress must be auto, plain, or off');
  const interactive = mode === 'auto' && Boolean(stream.isTTY);
  const enabled = interactive || mode === 'plain';
  let previous, rendered = false, rate = 0;
  function update(snapshot) {
    if (!enabled) return;
    const seconds = previous ? snapshot.elapsed - previous.elapsed : 0;
    if (seconds > 0) rate = (snapshot.requests - previous.requests) / seconds;
    previous = snapshot;
    const percentage = Math.round(snapshot.progress * 100);
    const timing = snapshot.duration === null ? `${snapshot.elapsed.toFixed(1)}s` : `${snapshot.elapsed.toFixed(1)}/${snapshot.duration.toFixed(1)}s`;
    const load = snapshot.scenarios ? `${snapshot.scenarios.filter(s => s.phase !== 'waiting' && s.phase !== 'finished').length}/${snapshot.scenarios.length} scenarios active` : snapshot.targetRate === null ? `target ${snapshot.targetVUs} VUs` : `target ${snapshot.targetRate.toFixed(1)} iter/s`;
    const work = snapshot.totalIterations === null ? '' : ` | started ${snapshot.iterationsStarted}/${snapshot.totalIterations}`;
    const stage = snapshot.stage === null ? '' : ` | stage ${snapshot.stage}/${snapshot.totalStages}`;
    const line = `loadstride ${snapshot.phase} ${percentage}% ${timing} | VUs ${snapshot.activeVUs} | req ${snapshot.requests} @${rate.toFixed(1)}/s | fail ${snapshot.failedRequests} | drop ${snapshot.droppedIterations} | ${load}${stage}${work} | checks failed ${snapshot.failedChecks} | errors ${snapshot.iterationErrors}`;
    if (interactive) {
      const columns = Number.isFinite(stream.columns) ? stream.columns : 120;
      const width = Math.max(1, columns - 1);
      stream.write(`\r\u001b[2K${line.length > width ? line.slice(0, Math.max(0, width - 1)) + '…' : line}`);
    } else stream.write(line + '\n');
    rendered = true;
  }
  function stop() {
    if (interactive && rendered) stream.write('\r\u001b[2K');
    rendered = false;
  }
  return { enabled, update, stop };
}
