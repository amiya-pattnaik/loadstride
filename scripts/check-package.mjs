// Verify the artifact a user installs, without publishing or using optional peers.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, mkdir, readFile, writeFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repository = fileURLToPath(new URL('../', import.meta.url));
const manifest = JSON.parse(await readFile(join(repository, 'package.json'), 'utf8'));
const scratch = await mkdtemp(join(tmpdir(), 'loadstride-package-check-'));
const env = { ...process.env, NO_COLOR: '1', npm_config_cache: join(scratch, 'npm-cache') };
for (const key of Object.keys(env)) if (key.startsWith('LOADSTRIDE_') || key === 'TARGET_URL') delete env[key];
const children = new Set();

async function command(executable, args, cwd, expected = 0) {
  const child = spawn(executable, args, { cwd, env });
  children.add(child);
  const closed = once(child, 'close');
  let stdout = '', stderr = '';
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stderr.on('data', chunk => { stderr += chunk; });
  const timer = setTimeout(() => child.kill('SIGTERM'), 60000);
  try {
    const [code] = await closed;
    assert.equal(code, expected, `${executable} ${args.join(' ')}\n${stdout}\n${stderr}`);
    return stdout;
  } finally { clearTimeout(timer); children.delete(child); }
}

const npm = (args, cwd, expected = 0) => process.env.npm_execpath
  ? command(process.execPath, [process.env.npm_execpath, ...args], cwd, expected)
  : command('npm', args, cwd, expected);
let target, gallery;
try {
  const [packed] = JSON.parse(await npm(['pack', '--json', '--ignore-scripts', '--pack-destination', scratch], repository));
  const files = packed.files.map(file => file.path);
  const required = ['package.json', 'LICENSE', 'README.md', 'CONTRIBUTING.md', 'SECURITY.md', 'bin/loadstride.js', 'src/index.js', 'src/calibration.js', 'src/calibration-worker.js', 'src/process-sampler.js', 'src/capacity-model.js', 'starter-kit/basic.js', 'docs/FIRST-RUN.md', 'docs/REPORT-SERVER.md', 'docs/BROWSER-CAPACITY.md'];
  for (const path of required) assert.ok(files.includes(path), `Missing package file: ${path}`);
  for (const path of files) {
    assert.ok(/^(bin\/|src\/|starter-kit\/|docs\/|package\.json$|README\.md$|LICENSE$|CHANGELOG\.md$|CONTRIBUTING\.md$|SECURITY\.md$|\.env\.(example|ramp\.example|scenarios\.example)$)/.test(path), `Unexpected package file: ${path}`);
    assert.ok(!path.split('/').some(part => part === '.env' || part === 'node_modules' || part === '.DS_Store' || part === '.git'), `Private/generated package file: ${path}`);
  }
  assert.equal(packed.version, manifest.version);
  const consumer = join(scratch, 'consumer');
  await mkdir(consumer);
  await writeFile(join(consumer, 'package.json'), JSON.stringify({ name: 'loadstride-preview-consumer', private: true, type: 'module' }));
  await npm(['install', '--offline', '--ignore-scripts', '--omit=optional', '--no-audit', '--no-fund', '--package-lock=false', join(scratch, packed.filename)], consumer);
  const installed = join(consumer, 'node_modules', 'loadstride');
  const cli = join(installed, 'bin', 'loadstride.js');
  // Exercise npm's installed executable link, as well as the entry point itself.
  assert.equal((await npm(['exec', '--offline', '--', 'loadstride', '--version'], consumer)).trim(), manifest.version);
  assert.match(await command(process.execPath, [cli, '--help'], consumer), /report serve/);
  // Node also has an --env-file option. The installed executable must leave
  // LoadStride's flag handling and configuration-error exit code to the tool.
  await npm(['exec', '--offline', '--', 'loadstride', 'run', 'missing.mjs', '--env-file', 'missing.env'], consumer, 2);
  for (const peer of ['playwright', 'acorn']) {
    assert.ok(!(await readdir(join(consumer, 'node_modules'))).includes(peer), `${peer} should be optional`);
  }
  target = createServer((req, res) => { res.setHeader('Content-Type', 'application/json'); res.end('{"ok":true}'); });
  target.listen(0, '127.0.0.1'); await once(target, 'listening');
  const url = `http://127.0.0.1:${target.address().port}`;
  const outputs = join(consumer, 'results');
  await command(process.execPath, [cli, 'run', join(installed, 'starter-kit/basic.js'), '--no-env', '--url', url,
    '--vus', '2', '--iterations', '10', '--report-dir', outputs, '--html-external-css', '--progress', 'off'], consumer);
  const [run] = await readdir(outputs);
  const report = JSON.parse(await readFile(join(outputs, run, 'report.json'), 'utf8'));
  assert.equal(report.passed, true); assert.equal(report.metrics.http_reqs.count, 10);
  const html = await readFile(join(outputs, run, 'report.html'), 'utf8');
  assert.match(html, /LoadStride/); assert.match(html, /report.html.css/);
  assert.ok((await readFile(join(outputs, run, 'report.html.css'), 'utf8')).length > 0);
  // A failed policy must retain output and return a failing CI exit code.
  const failing = join(consumer, 'failure.mjs');
  await writeFile(failing, `export const options = { vus: 1, iterations: 1, thresholds: { http_reqs: ['count==0'] } }; export default async ({http}) => { await http.get(${JSON.stringify(url)}); };`);
  const failedOutputs = join(consumer, 'failed-results');
  await command(process.execPath, [cli, 'run', failing, '--no-env', '--report-dir', failedOutputs, '--progress', 'off'], consumer, 1);
  const [failedRun] = await readdir(failedOutputs);
  assert.equal(JSON.parse(await readFile(join(failedOutputs, failedRun, 'report.json'), 'utf8')).passed, false);
  assert.match(await readFile(join(failedOutputs, failedRun, 'report.html'), 'utf8'), /LoadStride/);
  // Serve installed results using the shipped implementation on an isolated port.
  const { startReportServer } = await import(pathToFileURL(join(installed, 'src/report-server.js')));
  gallery = await startReportServer({ directory: outputs, port: 0 });
  const metadata = await (await fetch(gallery.url + '/api/reports')).json();
  assert.equal(metadata.reports.length, 1);
  assert.match(await (await fetch(gallery.url)).text(), /Saved date/);
  for (const path of [metadata.reports[0].html, metadata.reports[0].json, metadata.reports[0].html + '.css']) {
    assert.equal((await fetch(gallery.url + path)).status, 200);
  }
  console.log(`Package check passed: ${manifest.name}@${manifest.version}, ${files.length} files; clean offline HTTP install, executable, thresholds, JSON/HTML/CSS and report server.`);
} finally {
  for (const child of children) child.kill('SIGTERM');
  await gallery?.close();
  if (target?.listening) await new Promise(done => target.close(done));
  await rm(scratch, { recursive: true, force: true });
}
