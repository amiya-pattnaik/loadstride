import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseEnv, loadEnvFile, environmentOptions, mergeOptions } from '../src/config.js';
import { normalizeOptions } from '../src/options.js';
import { htmlReport } from '../src/report.js';
import { run } from '../src/index.js';

const cliPath = fileURLToPath(new URL('../bin/loadstride.js', import.meta.url));
function cleanEnv() {
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('LOADSTRIDE_') && key !== 'TARGET_URL'));
}
async function cli(args, cwd, env = cleanEnv()) {
  const child = spawn(process.execPath, [cliPath, ...args], { cwd, env });
  let stdout = '', stderr = '';
  child.stdout.on('data', chunk => stdout += chunk);
  child.stderr.on('data', chunk => stderr += chunk);
  const [code] = await once(child, 'close');
  return { code, stdout, stderr };
}
async function temporary(t) {
  const dir = await mkdtemp(join(tmpdir(), 'loadstride-config-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('report directories preserve repeated failed runs and explicit paths create parents', async t => {
  const dir = await temporary(t);
  await writeFile(join(dir, 'test.mjs'), 'export const options = { iterations: 1 }; export default () => { throw Error("expected"); };');
  for (let i = 0; i < 2; i++) {
    const result = await cli(['run', 'test.mjs', '--report-dir', 'reports/api'], dir);
    assert.equal(result.code, 1, result.stderr);
    assert.match(result.stdout, /JSON report:.*report.json/);
    assert.match(result.stdout, /HTML report:.*report.html/);
  }
  const runs = await readdir(join(dir, 'reports/api'));
  assert.equal(runs.length, 2);
  for (const name of runs) {
    const report = JSON.parse(await readFile(join(dir, 'reports/api', name, 'report.json'), 'utf8'));
    assert.equal(report.passed, false);
    assert.match(await readFile(join(dir, 'reports/api', name, 'report.html'), 'utf8'), />FAIL</);
  }
  const explicit = await cli(['run', 'test.mjs', '--json', 'nested/json/result.json', '--html', 'nested/html/result.html'], dir);
  assert.equal(explicit.code, 1, explicit.stderr);
  assert.equal(JSON.parse(await readFile(join(dir, 'nested/json/result.json'), 'utf8')).passed, false);
  await readFile(join(dir, 'nested/html/result.html'));
  const invalid = await cli(['run', 'missing.mjs', '--report-dir', 'reports', '--json', 'x.json'], dir);
  assert.equal(invalid.code, 2);
  assert.match(invalid.stderr, /Choose --report-dir/);
});

test('dotenv parser handles comments, export, quotes, CRLF, empty values and literal shell syntax', () => {
  const values = parseEnv(`\uFEFF# comment\r\nexport TARGET_URL="https://example.test/a#b" # comment\r\nLOADSTRIDE_VUS=5 # count\r\nEMPTY=\r\nLITERAL='$(echo bad)'\r\nTEXT="line\\nquote\\\""`);
  assert.equal(values.TARGET_URL, 'https://example.test/a#b');
  assert.equal(values.LOADSTRIDE_VUS, '5');
  assert.equal(values.EMPTY, '');
  assert.equal(values.LITERAL, '$(echo bad)');
  assert.equal(values.TEXT, 'line\nquote"');
  for (const source of ['bad line', 'KEY="unterminated', "KEY='ok' trailing"]) assert.throws(() => parseEnv(source), /line 1/);
});

test('loader preserves shell values, handles optional missing file, and rejects explicit missing file', async t => {
  const dir = await temporary(t);
  const path = join(dir, '.env');
  await writeFile(path, 'LOADSTRIDE_VUS=5\nTARGET_URL=http://example.test\n');
  const env = { LOADSTRIDE_VUS: '9' };
  await loadEnvFile(path, { env });
  assert.equal(env.LOADSTRIDE_VUS, '9');
  assert.equal(env.TARGET_URL, 'http://example.test');
  await loadEnvFile(join(dir, 'missing'), { env, optional: true });
  await assert.rejects(loadEnvFile(join(dir, 'missing')), { code: 'ENOENT' });
});

test('configuration selects workload mode and gives higher layers precedence', () => {
  const script = { executor: 'constant-arrival-rate', rate: 50, maxVUs: 20, duration: '10s', thresholds: { checks: ['rate==1'] } };
  const env = environmentOptions({ LOADSTRIDE_ITERATIONS: '100', LOADSTRIDE_VUS: '8', LOADSTRIDE_DURATION: '', UNRELATED: 'no' });
  const options = normalizeOptions(mergeOptions(script, env, { vus: 3 }));
  assert.equal(options.executor, 'constant-vus');
  assert.equal(options.iterations, 100);
  assert.equal(options.duration, undefined);
  assert.equal(options.rate, undefined);
  assert.equal(options.vus, 3);
  assert.deepEqual(options.thresholds, script.thresholds);
  const arrival = normalizeOptions(mergeOptions({ iterations: 50 }, { rate: 10, maxVUs: 4, duration: '1s' }));
  assert.equal(arrival.iterations, undefined);
  assert.equal(arrival.executor, 'constant-arrival-rate');
  assert.equal(arrival.rate, 10);
  assert.equal(normalizeOptions(mergeOptions(script, { executor: 'constant-vus', vus: 5 })).rate, undefined);
  assert.throws(() => mergeOptions({}, { duration: '1s', iterations: 10 }), /Choose duration/);
  assert.throws(() => mergeOptions({}, { rate: 1, iterations: 10 }), /Choose rate/);
  assert.throws(() => normalizeOptions(environmentOptions({ LOADSTRIDE_VUS: 'invalid' })), /vus/);
  const precise = { ...script, scheduling: 'precision' };
  assert.equal(normalizeOptions(mergeOptions(precise, environmentOptions({ LOADSTRIDE_SCHEDULING: 'timer' }))).scheduling, 'timer');
  assert.equal(normalizeOptions(mergeOptions(precise, { iterations: 1 })).scheduling, undefined);
  assert.equal(normalizeOptions(mergeOptions(precise, { stages: [{ duration: 10, target: 1 }] })).scheduling, undefined);
});

test('HTML report escapes user-controlled content and renders empty and failed runs', async () => {
  const report = await run({ options: { iterations: 1 }, default: () => { throw new Error('<script>alert("error")</script>'); } });
  const html = htmlReport(report, { title: '<img src=x onerror=bad>', generatedAt: '2026-10-11T00:00:00Z' });
  assert.match(html, /&lt;img src=x onerror=bad&gt;/);
  assert.match(html, /&lt;script&gt;alert\(&quot;error&quot;\)&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<script|<img|<link|src="https?:/);
  assert.match(html, /No request latency observations/);
  assert.match(html, /No thresholds configured/);
  assert.match(html, />FAIL<\/span>/);
  assert.match(html, /name="viewport"/);
});

test('CLI loads env before importing a script and generates matching JSON and HTML', async t => {
  const dir = await temporary(t);
  await writeFile(join(dir, '.env'), 'TARGET_URL=http://configured.test\nLOADSTRIDE_VUS=3\nLOADSTRIDE_ITERATIONS=2\n');
  await writeFile(join(dir, 'test.mjs'), `const target = process.env.TARGET_URL;\nexport const options = { rate: 50, maxVUs: 20, duration: '10s' };\nexport default () => { if (target !== 'http://configured.test') throw Error('env loaded too late'); };`);
  const result = await cli(['run', 'test.mjs', '--vus', '4', '--json', 'result.json', '--html', 'result.html'], dir, { ...cleanEnv(), LOADSTRIDE_VUS: '6' });
  assert.equal(result.code, 0, result.stderr);
  const report = JSON.parse(await readFile(join(dir, 'result.json'), 'utf8'));
  assert.equal(report.options.vus, 4);
  assert.equal(report.options.executor, 'constant-vus');
  assert.equal(report.metrics.iterations.count, 2);
  const html = await readFile(join(dir, 'result.html'), 'utf8');
  assert.match(html, /test.mjs/);
  assert.match(html, />PASS<\/span>/);
  assert.match(html, /4 VUs/);
  assert.doesNotMatch(html, /configured.test|TARGET_URL/);
});

test('CLI custom env file, shell priority, no-env and URL override work', async t => {
  const dir = await temporary(t);
  await writeFile(join(dir, 'custom.env'), 'TARGET_URL=http://file.test\nLOADSTRIDE_VUS=2\nLOADSTRIDE_ITERATIONS=1\n');
  await writeFile(join(dir, '.env'), 'LOADSTRIDE_ITERATIONS=3\n');
  await writeFile(join(dir, 'test.mjs'), `export default () => { if (process.env.TARGET_URL !== 'http://cli.test') throw Error('URL override failed'); };`);
  const result = await cli(['run', 'test.mjs', '--env-file', 'custom.env', '--url', 'http://cli.test', '--json', 'result.json'], dir, { ...cleanEnv(), LOADSTRIDE_VUS: '7' });
  assert.equal(result.code, 0, result.stderr);
  assert.equal(JSON.parse(await readFile(join(dir, 'result.json'), 'utf8')).options.vus, 7);
  await writeFile(join(dir, 'test.mjs'), 'export const options = { iterations: 1 }; export default () => {};');
  assert.equal((await cli(['run', 'test.mjs', '--no-env', '--json', 'no-env.json'], dir)).code, 0);
  assert.equal(JSON.parse(await readFile(join(dir, 'no-env.json'), 'utf8')).metrics.iterations.count, 1);
  assert.equal((await cli(['run', 'test.mjs', '--env-file', 'missing'], dir)).code, 2);
  assert.equal((await cli(['run', 'test.mjs', '--url', 'file:///tmp/target'], dir)).code, 2);
  assert.equal((await cli(['run', 'test.mjs', '--no-env', '--env-file', 'custom.env'], dir)).code, 2);
});
