#!/usr/bin/env -S node --
import { parseArgs } from 'node:util';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { writeFile, readFile, stat, mkdir, mkdtemp } from 'node:fs/promises';
import { dirname, extname, basename } from 'node:path';
import { run } from '../src/index.js';
import { loadEnvFile, environmentOptions, mergeOptions } from '../src/config.js';
import { progressRenderer } from '../src/progress.js';
import { startupBanner, brandedHeader } from '../src/banner.js';
import { loadComparison, comparisonText } from '../src/compare.js';
import { consoleReport } from '../src/console-report.js';
import { comparisonHtml, htmlReport, htmlReportWithStylesheet } from '../src/report.js';
import { startReportServer } from '../src/report-server.js';
import { importHar } from '../src/har.js';
import { recordBrowser, importPlaywrightFile } from '../src/record.js';
import { calibrateBrowser } from '../src/calibration.js';
import { projectCapacity } from '../src/capacity-model.js';

const help = `loadstride — Node.js HTTP and optional browser load testing

  loadstride run <test.js> [--vus 10] [--duration 30s | --iterations 100]
                   [--timeout 10s] [--json report.json] [--html report.html]
                   [--report-dir reports] (new run directory with JSON and HTML)
                   [--html-external-css] (CSS sidecar for Jenkins publication)
                   [--test-name checkout-api] [--environment staging]
                   [--env-file .env] [--no-env] [--url http://localhost:3000]
                   [--progress auto|plain|off] [--scheduling timer|precision]
  loadstride run <test.js> --rate 100 --max-vus 20 --duration 30s
  loadstride run <test.js> --executor ramping-vus --stages '[{"duration":"10s","target":20},{"duration":"10s","target":0}]'
  loadstride import har <recording.har> --host app.example.com --out load-tests/flow.js
                   [--login iteration|once-per-vu] [--login-steps 1] [--token-path access_token]
  loadstride record <url> --out load-tests/browser-flow.js
  loadstride import playwright <recording.spec.js> --out load-tests/browser-flow.js
  loadstride run <browser-flow.js> --engine browser --vus 2 --iterations 4 [--headed]
                   [--browser-max-vus 100] [--browser-processes 2]
  loadstride calibrate <browser-flow.js> --vu-steps 1,5,10,20,30 --duration 10s
                   [--repeats 2] [--warmup 2s] [--no-env] [--url <url>]
                   [--report-dir reports/calibration] (macOS/Linux)
  loadstride capacity <calibration.json> --cpus 16 --memory-gb 32
  loadstride compare <baseline.json> <current.json> [--html comparison.html]
  loadstride report serve [reports] [--host 127.0.0.1] [--port 8080]
  loadstride --help
  loadstride --version

Configuration precedence: CLI > shell environment > .env > script options. Iterations are total across all VUs.
Exit codes: 0 passed, 1 threshold/iteration failure, 2 configuration error, 130 interrupted.
`;
let interrupted = false;
try {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    help: { type: 'boolean', short: 'h' }, version: { type: 'boolean' },
    'test-name': { type: 'string' }, environment: { type: 'string' },
    vus: { type: 'string' }, duration: { type: 'string' }, iterations: { type: 'string' },
    rate: { type: 'string' }, 'max-vus': { type: 'string' },
    executor: { type: 'string' }, stages: { type: 'string' },
    'start-vus': { type: 'string' }, 'start-rate': { type: 'string' },
    progress: { type: 'string' },
    scheduling: { type: 'string' },
    'graceful-stop': { type: 'string' },
    timeout: { type: 'string' }, json: { type: 'string' }, html: { type: 'string' },
    'report-dir': { type: 'string' },
    'html-external-css': { type: 'boolean' }, port: { type: 'string' },
    'env-file': { type: 'string' }, 'no-env': { type: 'boolean' }, url: { type: 'string' },
    host: { type: 'string' }, out: { type: 'string' }, login: { type: 'string' },
    'login-steps': { type: 'string' }, 'token-path': { type: 'string' },
    engine: { type: 'string' }, headed: { type: 'boolean' },
    'browser-max-vus': { type: 'string' }, 'browser-processes': { type: 'string' },
    'vu-steps': { type: 'string' }, repeats: { type: 'string' }, warmup: { type: 'string' },
    cpus: { type: 'string' }, 'memory-gb': { type: 'string' },
  } });
  if (values.help) console.log(help);
  else if (values.version) console.log(JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).version);
  else if (positionals[0] === 'compare') {
    if (positionals.length !== 3 || Object.keys(values).some(key => key !== 'html') || values.html === '') throw new Error('Usage: loadstride compare <baseline.json> <current.json> [--html comparison.html]');
    const comparison = await loadComparison(positionals[1], positionals[2]);
    if (values.html !== undefined) {
      const output = resolve(values.html);
      let existing;
      try { existing = await stat(output); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      if (existing) {
        for (const file of positionals.slice(1)) {
          const input = await stat(file);
          if (input.dev === existing.dev && input.ino === existing.ino) throw new Error('Choose an HTML output path different from both input reports');
        }
      }
      await mkdir(dirname(output), { recursive: true });
      await writeFile(output, comparisonHtml(comparison));
    }
    console.log(comparisonText(comparison));
    if (values.html) console.log(`Comparison HTML: ${resolve(values.html)}`);
  }
  else if (positionals[0] === 'capacity') {
    if (positionals.length !== 2 || !values.cpus || !values['memory-gb'] || Object.keys(values).some(key => !['cpus', 'memory-gb'].includes(key))) throw new Error('Usage: loadstride capacity <calibration.json> --cpus 16 --memory-gb 32');
    const file = resolve(positionals[1]);
    if ((await stat(file)).size > 10 * 1024 ** 2) throw new Error('Calibration file exceeds 10 MiB');
    const suite = JSON.parse(await readFile(file, 'utf8'));
    const projection = projectCapacity(suite, { logicalCpus: Number(values.cpus), totalMemoryBytes: Number(values['memory-gb']) * 1024 ** 3 });
    console.log(brandedHeader('Unvalidated hardware planning estimate'));
    console.log(JSON.stringify(projection, null, 2));
  }
  else if (positionals[0] === 'calibrate') {
    const allowed = ['vu-steps', 'duration', 'repeats', 'warmup', 'timeout', 'graceful-stop', 'report-dir', 'url', 'env-file', 'no-env', 'engine', 'browser-max-vus', 'browser-processes'];
    if (positionals.length !== 2 || Object.keys(values).some(key => !allowed.includes(key))) throw new Error('Usage: loadstride calibrate <browser-flow.js> --vu-steps 1,5,10,20,30 [--duration 10s] [--repeats 2] [--warmup 2s] (see --help)');
    if (values['no-env'] && values['env-file']) throw new Error('Choose --env-file or --no-env');
    if (values['report-dir'] === '') throw new Error('--report-dir must not be empty');
    if (!values['no-env']) await loadEnvFile(resolve(values['env-file'] ?? '.env'), { optional: values['env-file'] === undefined });
    if (values.url !== undefined) {
      const url = new URL(values.url);
      if (!['http:', 'https:'].includes(url.protocol)) throw new Error('--url requires an HTTP or HTTPS URL');
      process.env.TARGET_URL = values.url;
    }
    const overrides = {};
    if (values.engine !== undefined) overrides.engine = values.engine;
    if (values.timeout !== undefined) overrides.timeout = values.timeout;
    if (values['graceful-stop'] !== undefined) overrides.gracefulStop = values['graceful-stop'];
    if (environmentOptions().browser) overrides.browser = environmentOptions().browser;
    for (const [flag, key] of [['browser-max-vus', 'maxVUs'], ['browser-processes', 'processes']]) {
      if (values[flag] !== undefined) overrides.browser = { ...overrides.browser, [key]: Number(values[flag]) };
    }
    const controller = new AbortController();
    const stop = () => { interrupted = true; controller.abort(new Error('Interrupted by user')); };
    process.once('SIGINT', stop); process.once('SIGTERM', stop);
    console.log(brandedHeader('Browser capacity calibration'));
    try {
      const result = await calibrateBrowser(positionals[1], {
        ...(values['vu-steps'] === undefined ? {} : { levels: values['vu-steps'].split(',').map(Number) }),
        ...(values.repeats === undefined ? {} : { repeats: Number(values.repeats) }),
        duration: values.duration, warmup: values.warmup, reportDirectory: values['report-dir'], overrides,
      }, { signal: controller.signal, onTrial: state => console.log(`  ${state.vus} VUs · repetition ${state.repeat}: ${state.phase}${state.phase === 'finished' ? state.passed ? ' (passed with headroom)' : ' (stopping at this level)' : ''}`) });
      console.log(`Highest observed passing level: ${result.suite.summary.highestObservedPassingVUs} VUs`);
      console.log(result.suite.summary.modelNote);
      console.log(`Calibration JSON: ${result.json}\nCalibration HTML: ${result.html}`);
      process.exitCode = result.suite.interrupted ? 130 : result.suite.summary.highestObservedPassingVUs ? 0 : 1;
    } finally { process.removeListener('SIGINT', stop); process.removeListener('SIGTERM', stop); }
  }
  else if (positionals[0] === 'report') {
    if (positionals[1] !== 'serve' || positionals.length > 3 || Object.keys(values).some(key => !['host', 'port'].includes(key))) {
      throw new Error('Usage: loadstride report serve [reports] [--host 127.0.0.1] [--port 8080]');
    }
    if (values.port !== undefined && !/^\d+$/.test(values.port)) throw new Error('Report server port must be an integer from 0 to 65535');
    const hosted = await startReportServer({ directory: positionals[2] ?? 'reports', host: values.host, port: values.port === undefined ? 8080 : Number(values.port) });
    console.log(brandedHeader('Report server'));
    console.log(`Report directory: ${hosted.root}\nReport server: ${hosted.url}\nPress Ctrl+C to stop.`);
    if (values.host && !['127.0.0.1', 'localhost', '::1'].includes(values.host)) console.log('For network access, use this machine’s reachable hostname or IP. This read-only server has no built-in login; use your company proxy for authenticated access.');
    await new Promise((done, reject) => {
      const cleanup = () => { process.removeListener('SIGINT', stop); process.removeListener('SIGTERM', stop); };
      const stop = () => { cleanup(); hosted.close().then(done, reject); };
      process.once('SIGINT', stop); process.once('SIGTERM', stop);
      hosted.server.once('close', () => { cleanup(); done(); });
    });
  }
  else if (positionals[0] === 'record') {
    if (positionals.length !== 2 || !values.out || Object.keys(values).some(key => key !== 'out')) throw new Error('Usage: loadstride record <url> --out <flow.js>');
    console.log(brandedHeader('Browser recording'));
    console.log('Use the opened browser and Inspector. Close the recording browser when finished.');
    const controller = new AbortController();
    const stop = () => { interrupted = true; controller.abort(); };
    process.once('SIGINT', stop); process.once('SIGTERM', stop);
    try {
      const result = await recordBrowser(positionals[1], values.out, { signal: controller.signal });
      console.log(`Browser script: ${resolve(values.out)}`);
      console.log(`Typed input placeholders: ${result.variables.join(', ') || 'none'}`);
      console.log('Review recorded URLs, values, and assertions before increasing browser VUs.');
    } catch (error) { if (controller.signal.aborted) { console.error(`loadstride: ${error.message}`); process.exitCode = 130; } else throw error; }
    finally { process.removeListener('SIGINT', stop); process.removeListener('SIGTERM', stop); }
  }
  else if (positionals[0] === 'import' && positionals[1] === 'playwright') {
    if (positionals.length !== 3 || !values.out || Object.keys(values).some(key => key !== 'out')) throw new Error('Usage: loadstride import playwright <recording.spec.js> --out <flow.js>');
    const result = await importPlaywrightFile(resolve(positionals[2]), values.out);
    console.log(`Browser script: ${resolve(values.out)}`);
    console.log(`Typed input placeholders: ${result.variables.join(', ') || 'none'}`);
  }
  else if (positionals[0] === 'import') {
    if (positionals.length !== 3 || positionals[1] !== 'har' || !values.out) throw new Error('Usage: loadstride import har <recording.har> --host <host> --out <flow.js>');
    if (Object.keys(values).some(key => !['host', 'out', 'login', 'login-steps', 'token-path'].includes(key))) throw new Error('Unsupported import flag (see --help)');
    if (!['.js', '.mjs'].includes(extname(values.out))) throw new Error('--out must be a .js or .mjs script');
    const path = resolve(positionals[2]);
    if ((await stat(path)).size > 20 * 1024 * 1024) throw new Error('HAR file exceeds the 20 MiB limit');
    const input = await readFile(path, 'utf8');
    if (Buffer.byteLength(input) > 20 * 1024 * 1024) throw new Error('HAR file exceeds the 20 MiB limit');
    let har;
    try { har = JSON.parse(input); } catch { throw new Error('Invalid HAR JSON'); }
    const result = importHar(har, { host: values.host, login: values.login, loginSteps: values['login-steps'] === undefined ? 0 : Number(values['login-steps']), tokenPath: values['token-path'] });
    await mkdir(dirname(resolve(values.out)), { recursive: true });
    await writeFile(resolve(values.out), result.source, { flag: 'wx', mode: 0o600 });
    console.log(`loadstride HAR import: ${result.summary.imported} requests → ${resolve(values.out)}`);
    console.log(`Skipped: ${JSON.stringify(result.summary.skipped)}`);
    console.log(`Configuration values: ${result.summary.variables.join(', ') || 'none detected'}`);
    for (const note of result.summary.notes) console.log(`  ${note}`);
  }
  else {
    if (['vu-steps', 'repeats', 'warmup', 'cpus', 'memory-gb'].some(key => values[key] !== undefined)) throw new Error('Calibration/capacity flags require loadstride calibrate or capacity');
    if (values.port !== undefined) throw new Error('--port requires loadstride report serve');
    if (['host', 'out', 'login', 'login-steps', 'token-path'].some(key => values[key] !== undefined)) throw new Error('Import flags require loadstride import har');
    if (positionals.length !== 2 || positionals[0] !== 'run') throw new Error('Usage: loadstride run <test.js> (see --help)');
    if (values.rate !== undefined && values.iterations !== undefined) throw new Error('Choose --rate or --iterations');
    if (values.duration && values.iterations) throw new Error('Choose --duration or --iterations');
    if (values['report-dir'] !== undefined && (values.json !== undefined || values.html !== undefined)) throw new Error('Choose --report-dir or explicit --json/--html paths');
    if (values['report-dir'] === '') throw new Error('--report-dir must not be empty');
    if (values['html-external-css'] && !values.html && !values['report-dir']) throw new Error('--html-external-css requires --html or --report-dir');
    if (values['html-external-css'] && values.html && values.json && resolve(values.json) === resolve(values.html) + '.css') throw new Error('JSON and CSS reports require different output paths');
    const overrides = {};
    for (const key of ['vus', 'duration', 'iterations', 'timeout']) {
      if (values[key] !== undefined) overrides[key] = ['vus', 'iterations'].includes(key) ? Number(values[key]) : values[key];
    }
    if (values['graceful-stop'] !== undefined) overrides.gracefulStop = values['graceful-stop'];
    if (values.json && values.html && resolve(values.json) === resolve(values.html)) throw new Error('JSON and HTML reports require different output paths');
    if (values.executor !== undefined) overrides.executor = values.executor;
    if (values.stages !== undefined) {
      try { overrides.stages = JSON.parse(values.stages); } catch { throw new Error('--stages must be a JSON array'); }
    }
    if (values['start-vus'] !== undefined) overrides.startVUs = Number(values['start-vus']);
    if (values['start-rate'] !== undefined) overrides.startRate = Number(values['start-rate']);
    if (values.rate !== undefined) overrides.rate = Number(values.rate);
    if (values['max-vus'] !== undefined) overrides.maxVUs = Number(values['max-vus']);
    if (values.scheduling !== undefined) overrides.scheduling = values.scheduling;
    if (values.engine !== undefined) overrides.engine = values.engine;
    for (const [flag, key] of [['browser-max-vus', 'maxVUs'], ['browser-processes', 'processes']]) {
      if (values[flag] !== undefined) overrides.browser = { ...overrides.browser, [key]: Number(values[flag]) };
    }
    if (values['no-env'] && values['env-file']) throw new Error('Choose --env-file or --no-env');
    if (!values['no-env']) await loadEnvFile(resolve(values['env-file'] ?? '.env'), { optional: values['env-file'] === undefined });
    if (values.url !== undefined) {
      const url = new URL(values.url);
      if (!['http:', 'https:'].includes(url.protocol)) throw new Error('--url requires an HTTP or HTTPS URL');
      process.env.TARGET_URL = values.url;
    }
    const labels = {};
    for (const [key, value] of Object.entries({
      testName: values['test-name'] ?? process.env.LOADSTRIDE_TEST_NAME,
      environment: values.environment ?? process.env.LOADSTRIDE_ENVIRONMENT,
    })) {
      if (value === undefined) continue;
      if (!value.trim() || value.trim().length > 120 || /[\u0000-\u001f\u007f]/.test(value)) throw new Error(`Invalid ${key} label (use 1–120 printable characters)`);
      labels[key] = value.trim();
    }
    const progress = progressRenderer({ mode: values.progress ?? process.env.LOADSTRIDE_PROGRESS ?? 'auto' });
    const scenario = await import(pathToFileURL(resolve(positionals[1])));
    const configuration = mergeOptions(scenario.options ?? {}, environmentOptions(), overrides);
    if (values.headed) {
      if (configuration.engine !== 'browser') throw new Error('--headed requires engine: browser');
      configuration.browser = { ...configuration.browser, headless: false };
    }
    console.log(startupBanner(configuration, { script: positionals[1], json: values.json ?? (values['report-dir'] ? `${values['report-dir']}/<new-run>/report.json` : undefined), html: values.html ?? (values['report-dir'] ? `${values['report-dir']}/<new-run>/report.html` : undefined) }));
    const controller = new AbortController();
    const stop = () => { interrupted = true; controller.abort(new Error('Interrupted by user')); };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    let report;
    try { report = await run({ ...scenario, options: configuration }, {}, { signal: controller.signal, onProgress: progress.enabled ? progress.update : undefined }); }
    finally { progress.stop(); process.removeListener('SIGINT', stop); process.removeListener('SIGTERM', stop); }
    if (Object.keys(labels).length) report.labels = labels;
    console.log(consoleReport(report));
    let json = values.json, html = values.html;
    if (values['report-dir'] !== undefined) {
      const base = resolve(values['report-dir']);
      await mkdir(base, { recursive: true });
      const directory = await mkdtemp(resolve(base, `run-${new Date().toISOString().replace(/[:.]/g, '-')}-`));
      json = resolve(directory, 'report.json');
      html = resolve(directory, 'report.html');
    }
    if (json) {
      await mkdir(dirname(resolve(json)), { recursive: true });
      await writeFile(resolve(json), JSON.stringify(report, null, 2) + '\n');
      console.log(`JSON report: ${resolve(json)}`);
    }
    if (html) {
      await mkdir(dirname(resolve(html)), { recursive: true });
      if (values['html-external-css']) {
        const cssPath = resolve(html) + '.css';
        const assets = htmlReportWithStylesheet(report, { title: positionals[1], stylesheet: encodeURIComponent(basename(cssPath)) });
        await writeFile(cssPath, assets.css);
        await writeFile(resolve(html), assets.html);
        console.log(`CSS report: ${cssPath}`);
      } else await writeFile(resolve(html), htmlReport(report, { title: positionals[1] }));
      console.log(`HTML report: ${resolve(html)}`);
    }
    process.exitCode = report.interrupted ? 130 : report.passed ? 0 : 1;
  }
} catch (error) {
  console.error(`loadstride: ${error.message}`);
  process.exitCode = interrupted ? 130 : 2;
}
