import { readFile } from 'node:fs/promises';

// Deliberately supports single-line dotenv values without executing shell code.
export function parseEnv(source) {
  const values = {};
  for (const [index, line] of source.replace(/^\uFEFF/, '').split(/\r?\n/).entries()) {
    if (/^\s*(#.*)?$/.test(line)) continue;
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!match) throw new Error(`Invalid env file syntax on line ${index + 1}`);
    let value = match[2];
    if (value.startsWith('"') || value.startsWith("'")) {
      const quote = value[0];
      let end = 1;
      for (; end < value.length; end++) {
        if (quote === '"' && value[end] === '\\') { end++; continue; }
        if (value[end] === quote) break;
      }
      if (end >= value.length || !/^\s*(#.*)?$/.test(value.slice(end + 1))) throw new Error(`Invalid quoted env value on line ${index + 1}`);
      value = value.slice(1, end);
      if (quote === '"') value = value.replace(/\\([nr"\\])/g, (_, c) => ({ n: '\n', r: '\r', '"': '"', '\\': '\\' })[c]);
    } else value = value.replace(/\s+#.*$/, '').trim();
    values[match[1]] = value;
  }
  return values;
}

export async function loadEnvFile(path, { optional = false, env = process.env } = {}) {
  let source;
  try { source = await readFile(path, 'utf8'); }
  catch (error) { if (optional && error.code === 'ENOENT') return; throw error; }
  for (const [key, value] of Object.entries(parseEnv(source))) {
    if (env[key] === undefined) env[key] = value;
  }
}

export function environmentOptions(env = process.env) {
  const mapping = {
    LOADSTRIDE_EXECUTOR: 'executor', LOADSTRIDE_VUS: 'vus', LOADSTRIDE_RATE: 'rate', LOADSTRIDE_MAX_VUS: 'maxVUs',
    LOADSTRIDE_DURATION: 'duration', LOADSTRIDE_ITERATIONS: 'iterations', LOADSTRIDE_TIMEOUT: 'timeout',
    LOADSTRIDE_GRACEFUL_STOP: 'gracefulStop', LOADSTRIDE_START_VUS: 'startVUs', LOADSTRIDE_START_RATE: 'startRate',
    LOADSTRIDE_SCHEDULING: 'scheduling',
    LOADSTRIDE_ENGINE: 'engine',
  };
  const numeric = new Set(['vus', 'rate', 'maxVUs', 'iterations', 'startVUs', 'startRate']);
  const options = {};
  for (const [variable, key] of Object.entries(mapping)) {
    if (env[variable] !== undefined && env[variable].trim() !== '') options[key] = numeric.has(key) ? Number(env[variable]) : env[variable];
  }
  if (env.LOADSTRIDE_STAGES?.trim()) {
    try { options.stages = JSON.parse(env.LOADSTRIDE_STAGES); }
    catch { throw new Error('LOADSTRIDE_STAGES must be a JSON array'); }
  }
  if (env.LOADSTRIDE_SCENARIOS?.trim()) {
    try { options.scenarios = JSON.parse(env.LOADSTRIDE_SCENARIOS); } catch { throw new Error('LOADSTRIDE_SCENARIOS must be a JSON object'); }
  }
  for (const [variable, key] of [['LOADSTRIDE_BROWSER_MAX_VUS', 'maxVUs'], ['LOADSTRIDE_BROWSER_PROCESSES', 'processes']]) {
    if (env[variable]?.trim()) options.browser = { ...options.browser, [key]: Number(env[variable]) };
  }
  return options;
}

export function mergeOptions(base, ...layers) {
  const options = { ...base };
  for (const layer of layers) {
    if (layer.stages !== undefined && ['duration', 'iterations', 'rate'].some(key => layer[key] !== undefined)) throw new Error('stages cannot be combined with duration, iterations, or rate');
    const ramping = layer.executor?.startsWith('ramping-') || layer.stages !== undefined;
    if (ramping) {
      delete options.duration; delete options.iterations; delete options.rate;
      if (layer.executor === undefined && !options.executor?.startsWith('ramping-')) options.executor = 'ramping-vus';
      if ((layer.executor ?? options.executor) === 'ramping-vus') { delete options.maxVUs; delete options.startRate; delete options.scheduling; }
      else delete options.startVUs;
    }
    if (layer.executor?.startsWith('constant-') || layer.rate !== undefined || layer.iterations !== undefined) {
      delete options.stages; delete options.startVUs; delete options.startRate;
    }

    if (layer.duration !== undefined && layer.iterations !== undefined) throw new Error('Choose duration or iterations in each configuration layer');
    if (layer.rate !== undefined && layer.iterations !== undefined) throw new Error('Choose rate or iterations in each configuration layer');
    if (layer.executor === 'constant-vus') { delete options.rate; delete options.maxVUs; delete options.scheduling; }
    if (layer.executor === 'constant-arrival-rate' || layer.rate !== undefined) delete options.iterations;
    if (layer.duration !== undefined) delete options.iterations;
    if (layer.iterations !== undefined) {
      delete options.duration; delete options.rate; delete options.maxVUs;
      delete options.scheduling;
      options.executor = 'constant-vus';
    } else if (layer.rate !== undefined && layer.executor === undefined) options.executor = 'constant-arrival-rate';
    const browser = layer.browser && typeof layer.browser === 'object' && !Array.isArray(layer.browser)
      ? { ...options.browser, ...layer.browser } : layer.browser;
    Object.assign(options, layer);
    if (layer.browser !== undefined) options.browser = browser;
  }
  return options;
}
