export function percentile(values, percent) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.round(percent / 100 * sorted.length) - 1)];
}
export function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  if (!sorted.length) return null;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}
export function assessAccounting(report, target, payloadBytes) {
  const m = report.metrics;
  const checks = {
    notInterrupted: !report.interrupted,
    noIterationErrors: m.iteration_errors.count === 0,
    requestCount: m.http_reqs.count === target.received && target.received === target.completed,
    noAbortedTargetRequests: target.aborted === 0 && target.active === 0,
    responseBytes: m.data_received.bytes === target.completed * payloadBytes && target.payloadBytes === m.data_received.bytes,
    failureCount: m.http_req_failed.count === target.failed,
    latencyCount: m.http_req_duration.count === m.http_reqs.count,
    iterationCount: m.iterations.count === m.iterations_started.count && m.iterations_started.count === m.http_reqs.count,
  };
  if (report.scheduler) checks.arrivalSlots = m.iterations_started.count + m.dropped_iterations.count === report.scheduler.plannedIterations;
  return { passed: Object.values(checks).every(Boolean), checks };
}
export function assessAccuracy(report, target, reference, config) {
  const accounting = assessAccounting(report, target, config.payloadBytes);
  const checks = { ...accounting.checks,
    referenceCount: reference.length === config.iterations,
    requestedCount: report.metrics.http_reqs.count === config.iterations,
    expectedFailures: report.metrics.http_req_failed.count === (config.failureEvery ? Math.floor(config.iterations / config.failureEvery) : 0),
    heldDelayIncluded: reference.every(s => s.duration >= config.delayMs + config.bodyDelayMs - 3),
    referenceRequestsSucceeded: reference.every(s => !s.error),
  };
  const percentileErrors = Object.fromEntries([50, 95, 99].map(p => {
    const exact = percentile(reference.map(s => s.duration), p);
    const observed = report.metrics.http_req_duration[`p(${p})`];
    const error = exact === null ? null : Math.abs(exact - observed);
    checks[`p${p}HistogramAccuracy`] = error !== null && error <= Math.max(.05, exact * .002);
    return [`p${p}`, { exact, histogram: observed, absoluteErrorMs: error }];
  }));
  const wrapperOverhead = reference.length ? Math.max(...reference.map(s => s.externalDuration - s.duration)) : null;
  checks.independentElapsedComparison = wrapperOverhead !== null && wrapperOverhead >= -.01 && wrapperOverhead < 25;
  return { passed: Object.values(checks).every(Boolean), checks, percentileErrors,
    maxWrapperOverheadMs: wrapperOverhead, delayFloorMs: config.delayMs + config.bodyDelayMs - 3 };
}
export const sustainableCriteria = { minimumDeliveredFraction: .99, maximumEventLoopUtilization: .85, maximumLoopDelayP99Ms: 50 };
export function assessCapacity(report, target, config) {
  const accounting = assessAccounting(report, target, config.payloadBytes);
  const planned = report.scheduler.plannedIterations;
  const deliveredFraction = planned ? report.metrics.iterations_started.count / planned : 0;
  const checks = {
    accurateAccounting: accounting.passed,
    delivery: deliveredFraction >= sustainableCriteria.minimumDeliveredFraction,
    noFailedRequests: report.metrics.http_req_failed.count === 0,
    generatorHeadroom: report.generator.eventLoopUtilization <= sustainableCriteria.maximumEventLoopUtilization && report.generator.eventLoopDelayP99 <= sustainableCriteria.maximumLoopDelayP99Ms,
    targetHeadroom: target.eventLoopUtilization <= sustainableCriteria.maximumEventLoopUtilization && target.eventLoopDelayP99 <= sustainableCriteria.maximumLoopDelayP99Ms,
  };
  return { accounting, sustainable: Object.values(checks).every(Boolean), checks, deliveredFraction };
}
export function capacitySummary(results) {
  const rates = [...new Set(results.map(r => r.config.rate))].sort((a, b) => a - b);
  const rows = rates.map(rate => {
    const runs = results.filter(r => r.config.rate === rate);
    return { rate, repeats: runs.length, sustainable: runs.every(r => r.assessment.sustainable),
      medianRequestsPerSecond: median(runs.map(r => r.generator.report.metrics.http_reqs.rate)),
      minimumDeliveredFraction: Math.min(...runs.map(r => r.assessment.deliveredFraction)),
      maximumDropCount: Math.max(...runs.map(r => r.generator.report.metrics.dropped_iterations.count)) };
  });
  return { rows, highestObservedSustainableRate: Math.max(0, ...rows.filter(r => r.sustainable).map(r => r.rate)) };
}
