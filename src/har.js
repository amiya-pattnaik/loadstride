const sensitive = /password|passwd|username|email|authorization|cookie|token|secret|api[-_]?key|csrf|xsrf|session/i;
const unsupportedAsset = /\.(?:css|js|map|png|jpe?g|gif|svg|ico|woff2?|ttf|mp4|webm|pdf)$/i;
class Variable { constructor(name, auth = false) { this.name = name; this.auth = auth; } }
const expression = value => value instanceof Variable ? value.auth ? 'authorization()' : `required(${JSON.stringify(value.name)})`
  : Array.isArray(value) ? `[${value.map(expression).join(', ')}]`
    : value && typeof value === 'object' ? `{${Object.entries(value).map(([key, item]) => `[${JSON.stringify(key)}]: ${expression(item)}`).join(', ')}}`
      : JSON.stringify(value);

export function importHar(har, { host, login = 'iteration', loginSteps = 0, tokenPath } = {}) {
  if (typeof host !== 'string' || !host || /[\s\\/@?#]/.test(host)) throw new Error('--host requires an exact hostname with optional port');
  try { new URL(`http://${host}`); } catch { throw new Error('Invalid --host'); }
  if (!['iteration', 'once-per-vu'].includes(login)) throw new Error('--login must be iteration or once-per-vu');
  if (!Number.isSafeInteger(loginSteps) || loginSteps < 0) throw new Error('--login-steps must be a nonnegative integer');
  if (login === 'once-per-vu' && !loginSteps) throw new Error('once-per-vu requires --login-steps');
  if (tokenPath !== undefined && (typeof tokenPath !== 'string' || !/^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/.test(tokenPath) || !loginSteps)) throw new Error('--token-path requires --login-steps and a dotted JSON field path');
  if (!Array.isArray(har?.log?.entries) || har.log.entries.length > 10000) throw new Error('HAR must contain log.entries with at most 10000 requests');
  const variables = new Set(), skipped = {}, steps = [];
  const skip = reason => { skipped[reason] = (skipped[reason] ?? 0) + 1; };
  const variable = (key, auth = false) => {
    const name = `LOADSTRIDE_${key.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}`;
    variables.add(name);
    return new Variable(name, auth);
  };
  const redact = (value, key = '') => {
    if (value !== null && typeof value !== 'object') return sensitive.test(key) ? variable(key) : value;
    if (Array.isArray(value)) return value.map(item => redact(item, key));
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, redact(item, sensitive.test(key) ? key : name)]));
    return value;
  };
  const entries = har.log.entries.map((entry, index) => ({ entry, index, time: Date.parse(entry?.startedDateTime) }));
  // HAR order is retained unless every entry has a valid recorded start time.
  if (entries.every(item => Number.isFinite(item.time))) entries.sort((a, b) => a.time - b.time || a.index - b.index);
  for (const { entry } of entries) {
    const request = entry?.request;
    let url;
    try { url = new URL(request?.url); } catch { skip('invalid URL'); continue; }
    if (!['http:', 'https:'].includes(url.protocol)) { skip('unsupported protocol'); continue; }
    if (url.host !== new URL(`${url.protocol}//${host}`).host) { skip('other host'); continue; }
    if (url.username || url.password) { skip('URL credentials'); continue; }
    const method = String(request.method ?? '').toUpperCase();
    if (method === 'OPTIONS') { skip('browser preflight'); continue; }
    if (!['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) { skip('unsupported method'); continue; }
    if ((entry._resourceType && !['xhr', 'fetch', 'document'].includes(entry._resourceType)) || unsupportedAsset.test(url.pathname)) { skip('static/non-API resource'); continue; }
    const query = [...url.searchParams].map(([key, value]) => [key, sensitive.test(key) ? variable(key) : value]);
    const headers = {};
    for (const header of request.headers ?? []) {
      if (typeof header?.name !== 'string' || typeof header.value !== 'string') continue;
      const name = header.name.toLowerCase();
      if (/^(?:cookie|set-cookie|proxy-authorization|host|content-length|connection|transfer-encoding|keep-alive|proxy-connection|te|trailer|upgrade|accept-encoding|user-agent|origin|referer|if-.*|sec-.*|:.*)$/.test(name)) continue;
      headers[name] = sensitive.test(name) ? variable(name, name === 'authorization') : header.value;
    }
    let body;
    const post = request.postData;
    if (post && !['GET', 'HEAD'].includes(method)) {
      if (headers['content-encoding'] && headers['content-encoding'] !== 'identity') { skip('compressed request body'); continue; }
      const mime = String(post.mimeType ?? headers['content-type'] ?? '').split(';')[0].toLowerCase();
      if (post.encoding || /multipart\/|octet-stream/.test(mime) || post.params?.some(p => p.fileName !== undefined)) { skip('binary/multipart body'); continue; }
      if (mime === 'application/json' || mime.endsWith('+json')) {
        try { body = { json: redact(JSON.parse(post.text ?? '')) }; }
        catch { skip('invalid JSON body'); continue; }
      } else if (mime === 'application/x-www-form-urlencoded') {
        const params = post.text !== undefined ? [...new URLSearchParams(post.text)] : (post.params ?? []).map(p => [p.name, p.value ?? '']);
        body = { form: params.map(([key, value]) => [key, sensitive.test(key) ? variable(key) : value]) };
      } else if (post.text !== undefined) body = { raw: variable(`BODY_${steps.length + 1}`) };
      else { skip('missing request body'); continue; }
      if (mime && !headers['content-type']) headers['content-type'] = post.mimeType;
    }
    const status = entry.response?.status;
    steps.push({ method, origin: url.origin, path: url.pathname, query, headers, body,
      status: Number.isInteger(status) && status >= 100 && status <= 599 ? status : null });
  }
  if (!steps.length) throw new Error('No supported requests match --host');
  if (loginSteps > steps.length) throw new Error('--login-steps exceeds the number of imported requests');
  const origins = new Set(steps.map(s => s.origin));
  if (origins.size !== 1) throw new Error('Selected host uses multiple schemes; split the recording into one origin per import');
  const stepCode = steps.map(step => {
    const fields = [`method: ${expression(step.method)}`, `url: target(${expression(step.path)}, ${expression(step.query)})`,
      `headers: ${expression(step.headers)}`, `expectedStatus: ${expression(step.status)}`];
    if (step.body?.json !== undefined) fields.push(`body: JSON.stringify(${expression(step.body.json)})`);
    if (step.body?.form) fields.push(`body: new URLSearchParams(${expression(step.body.form)}).toString()`);
    if (step.body?.raw) fields.push(`body: ${expression(step.body.raw)}`);
    return `    () => ({ ${fields.join(', ')} })`;
  }).join(',\n');
  const source = `// Generated by loadstride HAR import. Review IDs, assertions, and authentication before load.
// Requests run sequentially; redirects are recorded steps, not followed automatically.
// Captured cookies and response bodies are excluded. Other application data needs review.
import { readFileSync } from 'node:fs';

export const options = { vus: 1, iterations: 1, thresholds: { checks: ['rate==1'], http_req_failed: ['rate==0'] } };
export const replay = ${JSON.stringify({ login, loginSteps, tokenPath: tokenPath ?? null }, null, 2)};
let users = null;
if (process.env.LOADSTRIDE_USERS_FILE) {
  try { users = JSON.parse(readFileSync(process.env.LOADSTRIDE_USERS_FILE, 'utf8')); }
  catch { throw new Error('Cannot read valid JSON from LOADSTRIDE_USERS_FILE'); }
  if (!Array.isArray(users) || !users.length || users.length > 100000 || users.some(u => !u || typeof u !== 'object' || Array.isArray(u))) throw new Error('LOADSTRIDE_USERS_FILE must contain 1 to 100000 user objects');
}
const base = new URL(process.env.LOADSTRIDE_BASE_URL ?? ${JSON.stringify(steps[0].origin)});
if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password || base.pathname !== '/' || base.search || base.hash) throw new Error('LOADSTRIDE_BASE_URL must be an HTTP(S) origin without credentials or a path');

// Edit this hook for dynamic IDs or CSRF tokens. Values can be placed in
// session.state.values.LOADSTRIDE_CSRF_TOKEN and consumed by required() on later steps.
export async function afterResponse(response, stepNumber, session) {}

export default async function ({ http, check, session, vu }) {
  const reusable = replay.login === 'once-per-vu' && session.state.authenticated;
  if (!reusable) session.reset();
  const user = users ? users[vu - 1] : {};
  if (!user) throw new Error('LOADSTRIDE_USERS_FILE needs one user object per active VU');
  const required = name => {
    const value = session.state.values?.[name] ?? user[name] ?? process.env[name];
    if (value === undefined || value === '') throw new Error('Missing replay value: ' + name);
    return String(value);
  };
  const authorization = () => session.state.token ? 'Bearer ' + session.state.token : (user.LOADSTRIDE_AUTHORIZATION ?? process.env.LOADSTRIDE_AUTHORIZATION);
  const target = (path, query) => {
    const url = new URL(base.origin);
    url.pathname = path;
    for (const [key, value] of query) url.searchParams.append(key, value);
    return url.href;
  };
  const steps = [
${stepCode}
  ];
  try {
    for (let index = reusable ? replay.loginSteps : 0; index < steps.length; index++) {
      const step = steps[index]();
      const headers = Object.fromEntries(Object.entries(step.headers).filter(([, value]) => value !== undefined));
      if (session.state.token) headers.authorization = 'Bearer ' + session.state.token;
      const response = await http.request(step.method, step.url, { headers, body: step.body, redirect: 'manual' });
      const passed = check(response, { ['replay step ' + (index + 1)]: r => !r.error && (step.expectedStatus === null ? r.status >= 200 && r.status < 400 : r.status === step.expectedStatus) });
      if (!passed) throw new Error('Replay step ' + (index + 1) + ' failed');
      if (replay.tokenPath && index + 1 === replay.loginSteps) {
        let token = response.json();
        for (const key of replay.tokenPath.split('.')) token = token && Object.hasOwn(token, key) ? token[key] : undefined;
        if (typeof token !== 'string' || !token) throw new Error('Login response has no token at replay.tokenPath');
        session.state.token = token;
      }
      await afterResponse(response, index + 1, session);
      if (index + 1 === replay.loginSteps) session.state.authenticated = true;
    }
  } catch (error) { session.reset(); throw error; }
}
`;
  return { source, summary: { imported: steps.length, skipped, variables: [...variables].sort(), login, loginSteps,
    notes: ['Review dynamic IDs and authentication; correlation is explicit.', 'Cookies are scoped to the exact response host; cross-subdomain sharing is not emulated.',
      'Imported requests run sequentially with manual redirects; timing and browser concurrency are not reproduced.',
      ...(variables.has('LOADSTRIDE_AUTHORIZATION') && !tokenPath ? ['Set LOADSTRIDE_AUTHORIZATION or configure token extraction; recorded authorization values are omitted.'] : [])] } };
}
