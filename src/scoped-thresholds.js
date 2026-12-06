import { compileThresholds, evaluateThresholds } from './metrics.js';
import { metricLabel, breakdownLimit } from './breakdowns.js';

export function compileScopedThresholds(input = []) {
  if (!Array.isArray(input) || input.length > 100) throw new Error('scopedThresholds must be an array of at most 100 entries');
  const rules = input.flatMap((entry, index) => {
    const invalid = () => { throw new Error(`Invalid scopedThresholds entry ${index + 1}`); };
    if (!entry || typeof entry !== 'object' || Array.isArray(entry) || !['endpoint', 'transaction'].includes(entry.scope)) invalid();
    const allowed = entry.scope === 'endpoint' ? ['scope', 'source', 'method', 'name', 'thresholds'] : ['scope', 'name', 'thresholds'];
    if (Object.keys(entry).some(key => !allowed.includes(key))) invalid();
    const scope = { type: entry.scope, name: metricLabel(entry.name) };
    if (entry.scope === 'endpoint') {
      if (!['http', 'browser'].includes(entry.source) || typeof entry.method !== 'string' || !/^[!#$%&'*+.^_`|~0-9a-z-]{1,32}$/i.test(entry.method)) invalid();
      Object.assign(scope, { source: entry.source, method: entry.method.toUpperCase() });
    }
    const thresholds = entry.thresholds;
    const metrics = ['duration', 'failures', 'samples', ...(entry.scope === 'transaction' ? ['checks'] : [])];
    if (!thresholds || typeof thresholds !== 'object' || Array.isArray(thresholds) || !Object.keys(thresholds).length
      || Object.keys(thresholds).some(key => !metrics.includes(key))) invalid();
    for (const [metric, expressions] of Object.entries(thresholds)) {
      if (!Array.isArray(expressions) || !expressions.length || expressions.length > 20 || expressions.some(expression => typeof expression !== 'string' || expression.length > 200)) invalid();
      // Failure counts refer to failed requests/calls, not total observations.
      if (metric === 'failures' && expressions.some(expression => !/^(count|rate)\s*(<=|>=|<|>|==)/.test(expression))) invalid();
    }
    return compileThresholds(thresholds, { duration: 'trend', failures: 'counter', samples: 'counter' }).map(rule => {
      if (!Number.isFinite(rule.expected)) invalid();
      return { ...rule, scope };
    });
  });
  if (rules.length > 1000) throw new Error('scopedThresholds must contain at most 1000 rules');
  validateScopeReservations(rules.map(rule => rule.scope));
  return rules;
}

export function validateScopeReservations(scopes) {
  for (const type of ['endpoint', 'transaction']) {
    const keys = new Set(scopes.filter(scope => scope.type === type).map(scope => type === 'endpoint'
      ? JSON.stringify([scope.source, scope.method, scope.name]) : scope.name));
    if (keys.size > breakdownLimit) throw new Error(`Scoped thresholds exceed the ${breakdownLimit} ${type} label limit`);
  }
}

export function evaluateScopedThresholds(rules, breakdowns) {
  return rules.map(rule => {
    const scope = rule.scope;
    const row = (scope.type === 'endpoint' ? breakdowns.endpointResults : breakdowns.transactionResults)?.find(value =>
      !value.overflow && value.name === scope.name && (scope.type !== 'endpoint' || value.source === scope.source && value.method === scope.method));
    const count = row?.count ?? 0;
    const checks = row?.checks;
    if (!count || (rule.metric === 'checks' && !((checks?.passed ?? 0) + (checks?.failed ?? 0)))) {
      return { ...rule, actual: null, observed: false, passed: false, reason: rule.metric === 'checks' && count ? 'No checks observed' : 'No matching samples' };
    }
    const metrics = {
      duration: { type: 'trend', ...row.duration }, samples: { count, rate: row.rate },
      failures: { count: row.failed, rate: row.failureRate },
      checks: checks ? { ...checks, rate: checks.passed / (checks.passed + checks.failed) } : {},
    };
    return { ...evaluateThresholds([rule], metrics)[0], observed: true };
  });
}

export function thresholdLabel(rule) {
  const scope = rule.scope;
  if (!scope) return rule.metric;
  const target = scope.type === 'endpoint' ? `${scope.source} ${scope.method} ${JSON.stringify(scope.name)}` : `transaction ${JSON.stringify(scope.name)}`;
  return `${target} · ${rule.metric}`;
}
