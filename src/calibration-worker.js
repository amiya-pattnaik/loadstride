import { pathToFileURL } from 'node:url';
import { run } from './index.js';
import { environmentOptions, mergeOptions } from './config.js';
import { normalizeOptions } from './options.js';

const controller = new AbortController();
let scenario, configuration, measuring = false, active = 0, shuttingDown = false;
const stop = () => controller.abort(new Error('Calibration stopped'));
process.on('SIGINT', stop); process.on('SIGTERM', stop);
process.on('disconnect', () => { stop(); process.exit(); });
const send = message => { if (process.connected) process.send(message); };
process.on('message', async message => {
  if (message.action === 'shutdown') {
    shuttingDown = true; stop();
    if (!active && process.connected) process.disconnect();
    return;
  }
  if (message.action === 'cancel') { stop(); return; }
  active++;
  try {
    if (message.action === 'initialize') {
      const settings = message.settings;
      scenario = await import(pathToFileURL(settings.script));
      configuration = mergeOptions(scenario.options ?? {}, environmentOptions(), settings.overrides,
        { executor: 'constant-vus', vus: settings.vus, duration: settings.durationMs });
      delete configuration.iterations;
      if (configuration.scenarios || configuration.engine !== 'browser') throw new Error('Calibration requires a single browser workload (engine: browser)');
      configuration.browser = { ...configuration.browser, maxVUs: settings.ceiling };
      normalizeOptions(configuration);
      if (settings.warmupMs) {
        const warmup = await run({ ...scenario, options: { ...configuration, duration: settings.warmupMs } }, {}, { signal: controller.signal });
        if (warmup.interrupted || warmup.metrics.iteration_errors.count || warmup.metrics.browser_req_failed.rate > 0) throw new Error('Warmup failed; inspect the workload before increasing VUs');
      }
      send({ ready: true });
    } else if (message.action === 'measure' && scenario && !measuring) {
      measuring = true;
      const report = await run({ ...scenario, options: configuration }, {}, { signal: controller.signal });
      send({ report });
    }
  } catch (error) { send({ error: error.message }); }
  finally { active--; if (shuttingDown && !active && process.connected) process.disconnect(); }
});
