// Deliberately host-scoped: sibling-subdomain cookie sharing is not emulated.
// This avoids needing a public-suffix database in the dependency-free engine.
export class CookieJar {
  #cookies = new Map();
  clear() { this.#cookies.clear(); }
  store(url, lines, now = Date.now()) {
    const target = new URL(url);
    for (const line of lines) {
      if (line.length > 4096) continue;
      const [pair, ...attributes] = line.split(';');
      const equals = pair.indexOf('=');
      if (equals < 1) continue;
      const name = pair.slice(0, equals).trim(), value = pair.slice(equals + 1).trim();
      if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name) || /[\x00-\x20\x7f;,]/.test(value)) continue;
      const attrs = Object.fromEntries(attributes.map(part => {
        const split = part.indexOf('=');
        return split < 0 ? [part.trim().toLowerCase(), true] : [part.slice(0, split).trim().toLowerCase(), part.slice(split + 1).trim()];
      }));
      const domain = typeof attrs.domain === 'string' ? attrs.domain.replace(/^\./, '').toLowerCase() : target.hostname;
      if (domain !== target.hostname && !target.hostname.endsWith(`.${domain}`)) continue;
      if (attrs.secure && target.protocol !== 'https:') continue;
      if (name.startsWith('__Secure-') && (!attrs.secure || target.protocol !== 'https:')) continue;
      if (name.startsWith('__Host-') && (!attrs.secure || target.protocol !== 'https:' || attrs.domain !== undefined || attrs.path !== '/')) continue;
      const defaultPath = target.pathname.slice(0, target.pathname.lastIndexOf('/')) || '/';
      const path = typeof attrs.path === 'string' && attrs.path.startsWith('/') ? attrs.path : defaultPath;
      const key = JSON.stringify([target.hostname, path, name]);
      const previous = this.#cookies.get(key);
      // Insecure responses cannot replace a secure cookie.
      if (target.protocol !== 'https:' && [...this.#cookies.values()].some(c => c.host === target.hostname && c.name === name && c.secure && c.expires > now)) continue;
      let expires = typeof attrs.expires === 'string' ? Date.parse(attrs.expires) : Infinity;
      if (Number.isNaN(expires)) expires = Infinity;
      if (typeof attrs['max-age'] === 'string' && /^-?\d+$/.test(attrs['max-age'])) expires = now + Number(attrs['max-age']) * 1000;
      if (expires <= now) { this.#cookies.delete(key); continue; }
      for (const [id, cookie] of this.#cookies) if (cookie.expires <= now) this.#cookies.delete(id);
      if (!previous && this.#cookies.size >= 300) throw new Error('Session cookie limit exceeded (300)');
      this.#cookies.set(key, { host: target.hostname, path, name, value, secure: Boolean(attrs.secure), expires });
    }
  }
  header(url, now = Date.now()) {
    const target = new URL(url);
    const matching = [];
    for (const [id, cookie] of this.#cookies) {
      if (cookie.expires <= now) { this.#cookies.delete(id); continue; }
      if (cookie.host !== target.hostname || (cookie.secure && target.protocol !== 'https:')) continue;
      if (target.pathname !== cookie.path && !(target.pathname.startsWith(cookie.path) && (cookie.path.endsWith('/') || target.pathname[cookie.path.length] === '/'))) continue;
      matching.push(cookie);
    }
    return matching.sort((a, b) => b.path.length - a.path.length).map(c => `${c.name}=${c.value}`).join('; ');
  }
}
