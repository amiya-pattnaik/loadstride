import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export function startProcess(url) {
  const child = fork(fileURLToPath(url), [], { stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    env: Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('LOADSTRIDE_') && key !== 'TARGET_URL')) });
  let stderr = '', sequence = 0;
  const pending = new Map();
  child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-4000); });
  child.on('message', message => {
    const request = pending.get(message.id);
    if (!request) return;
    pending.delete(message.id); clearTimeout(request.timer);
    message.error ? request.reject(new Error(message.error)) : request.resolve(message.result);
  });
  const rejectAll = error => { for (const request of pending.values()) { clearTimeout(request.timer); request.reject(error); } pending.clear(); };
  child.on('error', rejectAll);
  child.on('exit', (code, signal) => rejectAll(new Error(`Benchmark process exited (${code ?? signal}) ${stderr}`)));
  function call(action, config, timeout = 30000) {
    if (!child.connected) return Promise.reject(new Error('Benchmark process disconnected'));
    const id = ++sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(new Error(`Benchmark process timed out: ${action}`)); }, timeout);
      pending.set(id, { resolve, reject, timer });
      child.send({ id, action, config }, error => { if (error) { pending.delete(id); clearTimeout(timer); reject(error); } });
    });
  }
  async function stop() {
    if (child.exitCode !== null || child.signalCode !== null) return;
    await new Promise(resolve => {
      const timer = setTimeout(() => child.kill('SIGKILL'), 2000);
      child.once('exit', () => { clearTimeout(timer); resolve(); });
      child.kill('SIGTERM');
    });
  }
  return { call, stop, pid: child.pid };
}

export function serve(handler) {
  process.on('message', async message => {
    try { process.send?.({ id: message.id, result: await handler(message.action, message.config) }); }
    catch (error) { process.send?.({ id: message.id, error: error.message }); }
  });
  process.on('disconnect', () => process.exit());
}
