// Bounded session storage for the local demo, not a production auth implementation.
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';

export class DemoSessions {
  constructor({ maxSessions = 10000, ttlMs = 300000, clock = () => performance.now() } = {}) {
    if (!Number.isSafeInteger(maxSessions) || maxSessions < 1 || !Number.isSafeInteger(ttlMs) || ttlMs < 1 || typeof clock !== 'function') {
      throw new Error('Invalid demo session limit, lifetime, or clock');
    }
    this.maxSessions = maxSessions;
    this.ttlMs = ttlMs;
    this.clock = clock;
    this.sessions = new Map();
    this.users = new Map();
  }
  remove(session) {
    this.sessions.delete(session.token);
    this.users.delete(session.username);
  }
  prune(now) {
    // Insertion order follows expiry: refreshing a login moves it to the end.
    // The default clock is monotonic, so stop at the first unexpired session.
    for (const session of this.sessions.values()) {
      if (session.expires > now) break;
      this.remove(session);
    }
  }
  login(username) {
    const now = this.clock();
    this.prune(now);
    let session = this.users.get(username);
    if (!session) {
      if (this.sessions.size >= this.maxSessions) return undefined;
      session = { username, token: randomUUID(), expires: now + this.ttlMs };
      this.users.set(username, session);
    } else {
      // Stable tokens keep parallel flows using shared demo credentials valid.
      session.expires = now + this.ttlMs;
      this.sessions.delete(session.token);
    }
    this.sessions.set(session.token, session);
    return session;
  }
  get(token) {
    const session = this.sessions.get(token);
    if (session && session.expires <= this.clock()) { this.remove(session); return undefined; }
    return session;
  }
}
