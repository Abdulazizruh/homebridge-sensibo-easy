import { EventEmitter } from 'node:events';
import { authHeaders } from './sensiboCloud.js';
import { API_BASE } from './settings.js';

const MAX_WAIT_MS = 5 * 60_000;

/**
 * Sensibo's event stream (Server-Sent Events): one connection for the whole account that says at
 * once when a device's state, connection or measurements change. Emits:
 *   'hello'                         the stream opened (read every device once now)
 *   'measurements' {id, measurements, podId?}
 *   'changed' {id, fields}          read that device again
 *   'up' / 'down'                   so the caller knows whether to fall back to reading every minute
 */
export class SensiboStream extends EventEmitter {
  /** @param {string} apiKey @param {{fetch?: typeof fetch, base?: string, firstWaitMs?: number, random?: () => number}} [options] */
  constructor(apiKey, options = {}) {
    super();
    this.apiKey = apiKey;
    this.fetch = options.fetch ?? globalThis.fetch;
    this.base = options.base ?? API_BASE;
    this.firstWaitMs = options.firstWaitMs ?? 3000;
    this.random = options.random ?? Math.random;
    this.up = false;
    this.stopped = false;
    this.failures = 0;
    this.heartbeatMs = 120_000;
  }

  start() {
    this.#open();
    return this;
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.retry);
    clearTimeout(this.watchdog);
    this.ctrl?.abort();
    this.up = false;
  }

  /** Silence for two heartbeats means the connection is dead even if it looks open. */
  #alive() {
    clearTimeout(this.watchdog);
    this.watchdog = setTimeout(() => this.ctrl?.abort(), this.heartbeatMs * 2 + 5000);
    this.watchdog.unref?.();
  }

  async #open() {
    if (this.stopped) {
      return;
    }
    let waitAtLeast = 0;
    this.ctrl = new AbortController();
    try {
      const res = await this.fetch(`${this.base}/stream`, {
        headers: { ...authHeaders(this.apiKey), Accept: 'text/event-stream' },
        signal: this.ctrl.signal,
      });
      if (res.status === 401 || res.status === 403) {
        // A refused key is reported by the regular reads; the stream just waits for a new key. Said once, so
        // the owner knows changes made elsewhere come with the regular read instead of at once.
        this.failures = 99;
        this.emit('refused');
        throw new Error('key refused');
      }
      if (!res.ok || !res.body) {
        waitAtLeast = Number(res.headers?.get?.('retry-after')) * 1000 || 0;
        throw new Error(`HTTP ${res.status}`);
      }
      this.#alive();
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        this.#alive();
        buf += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
        let cut;
        while ((cut = buf.indexOf('\n\n')) >= 0) {
          const again = this.#message(buf.slice(0, cut));
          buf = buf.slice(cut + 2);
          if (again) {
            this.ctrl.abort();
          }
        }
      }
    } catch { /* closed, refused or dropped: handled below */ }
    clearTimeout(this.watchdog);
    if (this.up) {
      this.up = false;
      this.emit('down');
    }
    if (this.stopped) {
      return;
    }
    // Wait before opening again: a few seconds first, longer after each failure, never in step with others.
    const base = Math.min(MAX_WAIT_MS, this.firstWaitMs * 2 ** Math.min(this.failures, 8));
    this.failures += 1;
    this.retry = setTimeout(() => this.#open(), Math.max(waitAtLeast, base * (0.75 + this.random() * 0.5)));
    this.retry.unref?.();
  }

  /** @returns {boolean} true when Sensibo asks to open the stream again */
  #message(block) {
    let event = 'message';
    const data = [];
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) {
        event = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        data.push(line.slice(5).trim());
      }
    }
    if (!data.length && event === 'message') {
      return false; // a heartbeat comment
    }
    let body = {};
    try {
      body = data.length ? JSON.parse(data.join('\n')) : {};
    } catch {
      return false;
    }
    if (event === 'hello') {
      this.heartbeatMs = (Number(body.heartbeatSeconds) || 120) * 1000;
      this.failures = 0;
      this.up = true;
      this.#alive();
      this.emit('up');
      this.emit('hello', body);
    } else if (event === 'measurements' || event === 'changed') {
      this.emit(event, body);
    } else if (event === 'resync') {
      this.failures = 0;
      return true;
    }
    return false;
  }
}
