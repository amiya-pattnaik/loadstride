import { normalizeOptions } from './options.js';

const logo = String.raw` _                    _ ____  _        _     _
| |    ___   __ _  __| / ___|| |_ _ __(_) __| | ___
| |   / _ \ / _' |/ _' \___ \| __| '__| |/ _' |/ _ \
| |__| (_) | (_| | (_| |___) | |_| |  | | (_| |  __/
|_____\___/ \__,_|\__,_|____/ \__|_|  |_|\__,_|\___|`;

export function brandedHeader(title = 'HTTP load testing', { stream = process.stdout } = {}) {
  const color = stream.isTTY && process.env.NO_COLOR === undefined && process.env.TERM !== 'dumb';
  const artwork = color ? `\u001b[96m${logo}\u001b[0m` : logo;
  const label = String(title).replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ');
  return ['', artwork, `  LoadStride · ${label}`, ''].join('\n');
}

export function startupBanner(configuration, { script, json, html, stream = process.stdout } = {}) {
  if (configuration.scenarios !== undefined) {
    const names = Object.keys(configuration.scenarios ?? {});
    if (!names.length) throw new Error('scenarios must not be empty');
    const color = stream.isTTY && process.env.NO_COLOR === undefined && process.env.TERM !== 'dumb';
    const text = ['', logo, '  LoadStride · HTTP load testing', '', '  execution: local', `     script: ${script}`,
      '   executor: multiple-scenarios', `  scenarios: ${names.join(', ')}`, `     output: ${[json, html].filter(Boolean).join(' | ') || 'terminal'}`, ''].join('\n');
    const safe = text.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, ' ');
    return color ? `\u001b[96m${safe}\u001b[0m` : safe;
  }
  const options = normalizeOptions(configuration);
  const color = stream.isTTY && process.env.NO_COLOR === undefined && process.env.TERM !== 'dumb';
  const accent = value => color ? `\u001b[96m${value}\u001b[0m` : String(value);
  const clean = value => String(value).replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ');
  const arrival = options.executor.endsWith('arrival-rate');
  const maximum = options.maxVUs ?? (options.stages ? Math.max(options.startVUs, ...options.stages.map(s => s.target)) : options.vus);
  const output = [json ? `JSON: ${clean(json)}` : '', html ? `HTML: ${clean(html)}` : ''].filter(Boolean).join(' | ') || 'terminal';
  const lines = [
    '', accent(logo), `  LoadStride · ${options.engine === 'browser' ? 'Browser' : 'HTTP'} load testing`, '',
    `  execution: ${accent('local')}`,
    `     script: ${accent(clean(script))}`,
    `   executor: ${accent(options.executor)}`,
    `     engine: ${accent(options.engine)}`,
    `     output: ${accent(output)}`, '',
    `   duration: ${accent(options.duration === undefined ? '-' : `${options.duration / 1000}s`)} | iterations: ${accent(options.iterations ?? '-')}`,
    `        VUs: ${accent(options.stages && !arrival ? `${options.startVUs} initial, ${maximum} peak target` : arrival ? `${maximum} max concurrent` : `${options.vus} concurrent`)}`,
  ];
  if (arrival) lines.push(`       rate: ${accent(options.stages ? `${options.startRate} initial iterations/s (ramping)` : `${options.rate} iterations/s`)}`);
  if (arrival) lines.push(` scheduling: ${accent(options.scheduling === 'precision' ? 'precision (experimental; higher CPU usage)' : 'timer')}`);
  if (options.stages) lines.push(`     stages: ${accent(options.stages.length)}`);
  if (options.engine === 'browser') lines.push(`    browser: ${accent(`${options.browser.type} | ${options.browser.headless ? 'headless' : 'headed'} | ${options.browser.processes} process(es) | context per ${options.browser.session} | configured ceiling ${options.browser.maxVUs} VUs`)}`);
  lines.push('');
  return lines.join('\n');
}
