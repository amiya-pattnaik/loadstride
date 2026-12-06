import { performance } from 'node:perf_hooks';
import { endpointLabel } from './breakdowns.js';

export function createHttp(metrics, runSignal, defaultTimeout, cookies) {
  async function request(method, url, options = {}) {
    const timeout = options.timeout ?? defaultTimeout;
    if (!Number.isFinite(timeout) || timeout <= 0) throw new Error('HTTP timeout must be positive milliseconds');
    const maxBodyBytes = options.maxBodyBytes ?? 1048576;
    if (!Number.isSafeInteger(maxBodyBytes) || maxBodyBytes < 0) throw new Error('maxBodyBytes must be a nonnegative integer');
    const endpoint = endpointLabel(method, url, options.name);
    const signal = AbortSignal.any([runSignal, AbortSignal.timeout(Math.ceil(timeout)), ...(options.signal ? [options.signal] : [])]);
    const start = performance.now();
    let status = 0, bytes = 0;
    try {
      let target = new URL(url), requestMethod = method.toUpperCase(), requestBody = options.body;
      const headers = new Headers(options.headers);
      const explicitCookie = headers.get('cookie');
      const redirect = options.redirect ?? 'follow';
      if (!['follow', 'manual', 'error'].includes(redirect)) throw new Error('Invalid redirect policy');
      let response;
      for (let hops = 0; ; hops++) {
        if (cookies) {
          headers.delete('cookie');
          const cookie = cookies.header(target);
          if (cookie || (hops === 0 && explicitCookie)) headers.set('cookie', [hops === 0 ? explicitCookie : '', cookie].filter(Boolean).join('; '));
        }
        response = await fetch(target, { method: requestMethod, headers, body: requestBody,
          redirect: cookies ? 'manual' : redirect, signal });
        if (!cookies) break;
        try { cookies.store(target, response.headers.getSetCookie()); }
        catch (error) { await response.body?.cancel(); throw error; }
        const location = response.headers.get('location');
        if (redirect !== 'follow' || ![301, 302, 303, 307, 308].includes(response.status) || !location) {
          if (redirect === 'error' && [301, 302, 303, 307, 308].includes(response.status)) {
            await response.body?.cancel();
            throw new Error('Redirect disallowed');
          }
          break;
        }
        await response.body?.cancel();
        if (hops >= 20) throw new Error('Too many redirects');
        const next = new URL(location, target);
        if (!['http:', 'https:'].includes(next.protocol) || next.username || next.password) throw new Error('Unsupported redirect target');
        if (next.origin !== target.origin) {
          for (const header of ['authorization', 'proxy-authorization', 'cookie', 'host']) headers.delete(header);
        }
        if ((response.status === 303 && !['GET', 'HEAD'].includes(requestMethod)) || ([301, 302].includes(response.status) && requestMethod === 'POST')) {
          requestMethod = 'GET'; requestBody = undefined;
          for (const header of ['content-type', 'content-length', 'content-encoding', 'content-language', 'content-location']) headers.delete(header);
        }
        target = next;
      }
      status = response.status;
      const chunks = [];
      let captured = 0;
      if (response.body) {
        for await (const chunk of response.body) {
          bytes += chunk.length;
          const remaining = maxBodyBytes - captured;
          if (remaining > 0) {
            const part = chunk.subarray(0, remaining);
            chunks.push(Buffer.from(part));
            captured += part.length;
          }
        }
      }
      const ms = performance.now() - start;
      metrics.request(ms, status, bytes, undefined, endpoint);
      const body = Buffer.concat(chunks).toString('utf8');
      return {
        status, headers: Object.fromEntries(response.headers), body,
        bodyTruncated: bytes > maxBodyBytes, bytes, duration: ms, error: null,
        json() { if (this.bodyTruncated) throw new Error('Response body was truncated'); return JSON.parse(body); },
      };
    } catch (error) {
      const ms = performance.now() - start;
      const causeCode = error.cause?.code ?? error.code;
      const errorCode = typeof causeCode === 'string' && /^[A-Z][A-Z0-9_]{1,63}$/.test(causeCode) ? causeCode : null;
      metrics.request(ms, status, bytes, errorCode ? new Error(`${error.message} [${errorCode}]`) : error, endpoint);
      return { status, headers: {}, body: '', bodyTruncated: false, bytes, duration: ms, error: error.message, errorCode,
        json() { throw new Error('No response body after a request error'); } };
    }
  }
  return {
    request,
    get: (url, options) => request('GET', url, options),
    post: (url, body, options = {}) => request('POST', url, { ...options, body }),
    put: (url, body, options = {}) => request('PUT', url, { ...options, body }),
    patch: (url, body, options = {}) => request('PATCH', url, { ...options, body }),
    del: (url, options) => request('DELETE', url, options),
  };
}
