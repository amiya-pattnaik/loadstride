// Piecewise linear target profile. Arrival areas are in iterations (rate * seconds).
export function stageProfile(stages, initial) {
  let end = 0, area = 0, previous = initial;
  const segments = stages.map(stage => {
    const segment = { start: end, end: end + stage.duration, duration: stage.duration,
      from: previous, to: stage.target, areaStart: area };
    end = segment.end;
    area += stage.duration * (previous + stage.target) / 2000;
    segment.areaEnd = area;
    previous = stage.target;
    return segment;
  });
  function valueAt(ms) {
    if (ms >= end) return previous;
    const s = segments.find(s => ms < s.end) ?? segments[0];
    return s.from + (s.to - s.from) * Math.max(0, ms - s.start) / s.duration;
  }
  function areaAt(ms) {
    if (ms >= end) return area;
    const s = segments.find(s => ms < s.end) ?? segments[0];
    const t = Math.max(0, ms - s.start);
    return s.areaStart + (s.from * t + (s.to - s.from) / s.duration * t * t / 2) / 1000;
  }
  function timeForArea(index) {
    // Strict end comparison skips zero-rate plateaus at exact integer boundaries.
    const s = segments.find(s => s.areaEnd > index);
    if (!s) return end;
    const demand = (index - s.areaStart) * 1000;
    if (demand <= 0) return s.start;
    const slope = (s.to - s.from) / s.duration;
    const t = Math.abs(slope) < 1e-12 ? demand / s.from
      : 2 * demand / (s.from + Math.sqrt(Math.max(0, s.from * s.from + 2 * slope * demand)));
    return s.start + Math.min(s.duration, t);
  }
  return { segments, duration: end, area, valueAt, areaAt, timeForArea };
}
