export const capacityCriteria = Object.freeze({
  maximumCpuFraction: .8, maximumRssFraction: .6, minimumAvailableBytes: 256 * 1024 ** 2,
  maximumHostCpuFraction: .9, maximumEventLoopUtilization: .85, maximumLoopDelayP99Ms: 50,
});

export function assessCalibration(report, resources, hardware, criteria = capacityCriteria) {
  const m = report.metrics;
  const requests = report.options.engine === 'browser' ? m.browser_reqs : m.http_reqs;
  const failed = report.options.engine === 'browser' ? m.browser_req_failed?.rate : m.http_req_failed?.rate;
  const checks = {
    workloadPassed: report.passed && !report.interrupted,
    completedWork: m.iterations.count >= report.options.vus && requests?.count > 0,
    noRequestFailures: failed === 0,
    noPageErrors: (m.browser_page_errors?.count ?? 0) === 0,
    allVUsStarted: report.peakVUs === report.options.vus,
    resourceSamples: !resources.error && resources.samples >= 3 && resources.maximumSampleGapMs <= 2500,
    generatorCpuHeadroom: resources.cpuMeanCores <= hardware.logicalCpus * criteria.maximumCpuFraction,
    generatorMemoryHeadroom: resources.peakTreeRssBytes <= hardware.totalMemoryBytes * criteria.maximumRssFraction,
    hostMemoryHeadroom: Number.isFinite(resources.minimumAvailableBytes) && resources.minimumAvailableBytes >= criteria.minimumAvailableBytes,
    hostCpuHeadroom: resources.peakHostCpuFraction <= criteria.maximumHostCpuFraction,
    nodeHeadroom: report.generator.eventLoopUtilization <= criteria.maximumEventLoopUtilization
      && report.generator.eventLoopDelayP99 <= criteria.maximumLoopDelayP99Ms,
  };
  return { passed: Object.values(checks).every(Boolean), checks };
}

export function linearFit(points) {
  if (points.length < 3) return null;
  const n = points.length, x = points.reduce((s, p) => s + p[0], 0) / n, y = points.reduce((s, p) => s + p[1], 0) / n;
  const xx = points.reduce((s, p) => s + (p[0] - x) ** 2, 0);
  const yy = points.reduce((s, p) => s + (p[1] - y) ** 2, 0);
  if (!xx || !yy || points.some(p => !p.every(Number.isFinite))) return null;
  const slope = points.reduce((s, p) => s + (p[0] - x) * (p[1] - y), 0) / xx;
  const intercept = Math.max(0, y - slope * x);
  const rSquared = 1 - points.reduce((s, p) => s + (p[1] - (intercept + slope * p[0])) ** 2, 0) / yy;
  return slope > 0 && rSquared >= .8 ? { slope, intercept, rSquared } : null;
}

const median = values => {
  const sorted = [...values].sort((a, b) => a - b), i = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[i] : (sorted[i - 1] + sorted[i]) / 2;
};

export function summarizeCalibration(runs, { repeats, durationMs }) {
  const levels = [...new Set(runs.map(run => run.vus))].sort((a, b) => a - b);
  const rows = levels.map(vus => {
    const samples = runs.filter(run => run.vus === vus);
    return { vus, repeats: samples.length,
      passed: samples.length === repeats && samples.every(run => !run.error && run.assessment?.passed),
      medianCpuCores: median(samples.map(run => run.resources?.cpuMeanCores ?? 0)),
      medianPeakRssBytes: median(samples.map(run => run.resources?.peakTreeRssBytes ?? 0)),
      reasons: [...new Set(samples.flatMap(run => run.error ? [run.error] : Object.entries(run.assessment.checks).filter(([, passed]) => !passed).map(([name]) => name)))],
    };
  });
  // Only the contiguous passing prefix counts; never skip a failed level.
  const passing = [];
  for (const row of rows) { if (!row.passed) break; passing.push(row); }
  const cpu = linearFit(passing.map(row => [row.vus, row.medianCpuCores]));
  const memory = linearFit(passing.map(row => [row.vus, row.medianPeakRssBytes]));
  const model = repeats >= 2 && durationMs >= 5000 && cpu && memory
    ? { cpu, memory, minimumMeasuredVUs: passing[0].vus, maximumMeasuredVUs: passing.at(-1).vus, points: passing.length } : null;
  return { rows, highestObservedPassingVUs: passing.at(-1)?.vus ?? 0, model,
    modelNote: model ? 'Resource-only linear planning model; not a validated capacity prediction.'
      : 'No projection: need at least three passing VU levels, two repeats, >=5 seconds each, and positive CPU/RSS fits with R² >=0.8.' };
}

export function projectCapacity(suite, { logicalCpus, totalMemoryBytes }) {
  if (suite?.kind !== 'loadstride-calibration' || suite.version !== 1 || !suite.summary?.model) throw new Error('This calibration has no usable resource model');
  if (!Number.isSafeInteger(logicalCpus) || logicalCpus < 1 || logicalCpus > 4096
      || !Number.isFinite(totalMemoryBytes) || totalMemoryBytes < 1024 ** 3 || totalMemoryBytes > 1024 ** 5) throw new Error('Provide 1–4096 logical CPUs and 1–1048576 GiB of memory');
  const { cpu, memory, maximumMeasuredVUs } = suite.summary.model;
  for (const fit of [cpu, memory]) if (!fit || !Number.isFinite(fit.slope) || fit.slope <= 0 || !Number.isFinite(fit.intercept)
    || fit.intercept < 0 || !Number.isFinite(fit.rSquared) || fit.rSquared < .8 || fit.rSquared > 1) throw new Error('Invalid saved resource model');
  if (!Number.isSafeInteger(maximumMeasuredVUs) || maximumMeasuredVUs < 1) throw new Error('Invalid measured VU range');
  const cpuBound = Math.max(0, Math.floor((logicalCpus * capacityCriteria.maximumCpuFraction - cpu.intercept) / cpu.slope));
  const memoryBound = Math.max(0, Math.floor((totalMemoryBytes * capacityCriteria.maximumRssFraction - memory.intercept) / memory.slope));
  const estimatedResourceCeilingVUs = Math.min(100000, cpuBound, memoryBound);
  const firstFailedLevel = suite.summary.rows?.find(row => !row.passed);
  return { logicalCpus, totalMemoryBytes, estimatedResourceCeilingVUs, cpuBound, memoryBound,
    extrapolated: estimatedResourceCeilingVUs > maximumMeasuredVUs, validated: false,
    sourceObservedPassingVUs: suite.summary.highestObservedPassingVUs ?? maximumMeasuredVUs,
    sourceFirstFailedLevel: firstFailedLevel ? { vus: firstFailedLevel.vus, reasons: firstFailedLevel.reasons } : null,
    sourceFailureWarning: firstFailedLevel ? 'The source sweep stopped at this failed level. Extra CPU/RAM may not resolve these gates; this resource estimate does not override that observation.' : null,
    note: 'Planning estimate only. Assumes comparable per-core speed, same workload/browser/process/session settings and dedicated resources. Does not predict throughput, target limits or Node event-loop capacity. Calibrate the destination machine before using this count.' };
}
