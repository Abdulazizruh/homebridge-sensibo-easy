import { EventEmitter } from 'node:events';
import { HapClient } from './hap/client.js';

const short = (type) => String(type).split('-')[0].replace(/^0+/, '').toUpperCase();
const SHAPES = { BC: 'heaterCooler', '4A': 'thermostat', BB: 'purifier' };
const THERMO = { 1: 'heat', 2: 'cool', 3: 'auto' };
const COOLER = { 0: 'auto', 1: 'heat', 2: 'cool' };
const back = (map, mode) => Number(Object.keys(map).find((k) => map[k] === mode));
// Quick at first, so a first connection that fails for a moment heals in seconds; then slower.
const RETRY_MS = [2_000, 4_000, 8_000, 15_000, 30_000, 60_000];

/** Finds what the linked accessory is and where its basic controls are. */
export function readShape(db) {
  for (const acc of db?.accessories ?? []) {
    for (const svc of acc.services ?? []) {
      const shape = SHAPES[short(svc.type)];
      if (shape) {
        const chars = {};
        for (const other of acc.services) {
          for (const c of other.characteristics ?? []) {
            const key = short(c.type);
            // The main service's own characteristics win over the same kind elsewhere (a separate sensor).
            if (other === svc || !chars[key]) {
              chars[key] = { aid: acc.aid, iid: c.iid, value: c.value, min: c.minValue, max: c.maxValue, step: c.minStep, valid: c['valid-values'], own: other === svc };
            }
          }
        }
        return { shape, chars };
      }
    }
  }
  return null;
}

/**
 * The link on the home network to one Sensibo device that carries HomeKit itself. It gives the
 * basics (power, cooling/heating mode, target temperature, room temperature) faster. The device still needs internet to carry out commands.
 */
export class LocalLink extends EventEmitter {
  /**
   * @param {{hapId: string, address: string, port: number, pairing: object}} record
   * @param {{log: any, name?: string, findAddress?: Function, createClient?: Function, retryMs?: number[]}} deps
   */
  constructor(record, deps) {
    super();
    this.record = record;
    this.log = deps.log;
    this.name = deps.name ?? record.hapId;
    this.findAddress = deps.findAddress ?? (async () => null);
    // A short time limit: a command that cannot go on the home network falls back to the cloud quickly.
    this.createClient = deps.createClient ?? ((where) => new HapClient({ ...where, timeoutMs: 4000 }));
    this.retryMs = deps.retryMs ?? RETRY_MS;
    this.where = { address: record.address, port: record.port };
    this.client = null;
    this.info = null;
    this.ready = false;
    this.unlinked = false;
    this.stopped = false;
    this.tries = 0;
  }

  start() {
    this.#open();
    return this;
  }

  /** Drops the current session and opens a fresh one now. */
  async reopen() {
    clearTimeout(this.timer);
    const old = this.client;
    old?.removeAllListeners();
    old?.close();
    this.quiet = true; // still linked: no "linked" line for a fresh session
    await this.#open();
    this.quiet = false;
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    clearTimeout(this.quietTimer);
    this.client?.removeAllListeners();
    this.client?.close();
    this.ready = false;
  }

  async #open() {
    if (this.stopped) {
      return;
    }
    const client = this.createClient(this.where);
    this.client = client;
    try {
      await client.verify(this.record.pairing);
      const db = await client.accessories();
      // What the device offers over HomeKit, by service: kept for the diagnostics, so more can be used locally later.
      this.offers = (db?.accessories ?? []).flatMap((a) => (a.services ?? []).map((s) => `${short(s.type)}[${(s.characteristics ?? []).map((c) => short(c.type)).join(',')}]`)).join(' ');
      const info = readShape(db);
      if (!info) {
        throw new Error('it offers no air conditioner or purifier over HomeKit');
      }
      this.info = info;
      const wanted = ['B0', 'B2', '33', '35', 'D', '12', '11', '10'].map((k) => info.chars[k]).filter(Boolean);
      await client.subscribe(wanted).catch(() => {});
      client.on('event', (list) => this.#events(list));
      client.once('close', () => this.#lost('the connection closed'));
      this.tries = 0;
      if (!this.ready || this.quiet) {
        if (!this.ready && (!this.drops || this.saidDrop)) {
          this.log.info(`${this.name}: ${this.saidDrop ? 'linked on the home network again' : 'linked on the home network'}.`);
          this.saidDrop = false;
        }
        this.ready = true;
      }
      this.emit('change');
    } catch (err) {
      client.removeAllListeners();
      client.close();
      if (err.kind === 'unlinked') {
        this.unlinked = true;
        this.ready = false;
        this.log.warn(`${this.name}: the device no longer accepts the local link. Link it again in the settings.`);
        this.emit('change');
        return;
      }
      this.#lost(err.message);
    }
  }

  #lost(why) {
    if (this.stopped) {
      return;
    }
    if (this.ready) {
      this.ready = false;
      this.emit('change');
      // A short drop that heals by itself is not worth a log line; one that lasts is.
      this.drops = (this.drops ?? 0) + 1;
      clearTimeout(this.quietTimer);
      this.quietTimer = setTimeout(() => {
        if (!this.ready && !this.stopped) {
          this.saidDrop = true;
          this.log.warn(`${this.name}: the link on the home network dropped (${why}); trying again.`);
        }
      }, this.quietMs ?? 30_000);
      this.quietTimer.unref?.();
    }
    const wait = this.retryMs[Math.min(this.tries, this.retryMs.length - 1)];
    this.tries += 1;
    // A first link that does not open is said with its reason, once for each reason: without it a device that
    // links a minute late leaves nothing to go by.
    if (!this.ready && !this.drops && this.saidWhy !== why) {
      this.saidWhy = why;
      this.log.info(`${this.name}: not linked on the home network yet (${why}); trying again in ${Math.round(wait / 1000)} s.`);
    }
    this.timer = setTimeout(async () => {
      // After a few misses the device may have a new address: ask the network where it is.
      if (this.tries >= 3) {
        const found = await this.findAddress(this.record.hapId).catch(() => null);
        if (found) {
          this.where = found;
        }
      }
      this.#open();
    }, wait);
    this.timer.unref?.();
  }

  #events(list) {
    let changed = false;
    for (const e of list) {
      const c = Object.values(this.info?.chars ?? {}).find((x) => x.aid === e.aid && x.iid === e.iid);
      if (c && c.value !== e.value) {
        c.value = e.value;
        changed = true;
      }
    }
    if (changed) {
      this.emit('change');
    }
  }

  /** What the device says now: {on, mode, targetTemperature, temperature, humidity}; a missing key is unknown. */
  get state() {
    const c = this.info?.chars;
    if (!this.ready || !c) {
      return null;
    }
    const out = {};
    const num = (k) => (Number.isFinite(Number(c[k]?.value)) && c[k]?.value !== null ? Number(c[k].value) : undefined);
    if (this.info.shape === 'thermostat') {
      const target = num('33');
      if (target !== undefined) {
        out.on = target !== 0;
        if (THERMO[target]) {
          out.mode = THERMO[target];
        }
      }
      out.targetTemperature = num('35');
    } else {
      if (num('B0') !== undefined) {
        out.on = num('B0') === 1;
      }
      if (this.info.shape === 'heaterCooler') {
        out.mode = COOLER[num('B2')];
        out.targetTemperature = out.mode === 'heat' ? num('12') ?? num('D') : num('D') ?? num('12');
      }
    }
    out.temperature = num('11');
    out.humidity = num('10');
    return Object.fromEntries(Object.entries(out).filter(([, v]) => v !== undefined));
  }

  /**
   * Asks the device now for power, mode and target, instead of waiting for it to say: for the moment a command's
   * answer was lost and what the device did with it is not known. Rejects when the device does not answer.
   * @returns {Promise<{on?: boolean, mode?: string, targetTemperature?: number}>}
   */
  async read(timeoutMs = 4000) {
    const client = this.client;
    const c = this.info?.chars;
    if (!this.ready || !client || !c) {
      throw new Error('the link on the home network is not answering');
    }
    const ids = ['B0', 'B2', '33', '35', 'D', '12'].map((k) => c[k]).filter(Boolean).map((x) => ({ aid: x.aid, iid: x.iid }));
    let timer;
    const list = await Promise.race([
      client.read(ids),
      new Promise((resolve, reject) => { timer = setTimeout(() => reject(new Error('timeout')), timeoutMs); }),
    ]).finally(() => clearTimeout(timer));
    this.#events(list.filter((e) => e.value !== undefined));
    return this.state ?? {};
  }

  /** Whether this change is one of the basics the local link carries. */
  canDo(patch) {
    if (!this.ready) {
      return false;
    }
    const keys = Object.keys(patch).filter((k) => k !== 'temperatureUnit');
    if (this.info.shape === 'purifier') {
      return keys.every((k) => k === 'on');
    }
    return keys.every((k) => ['on', 'mode', 'targetTemperature'].includes(k)) && (!patch.mode || ['cool', 'heat', 'auto'].includes(patch.mode));
  }

  /** Sends a change of the basics to the device. `ac` is the state before the change. */
  async set(patch, ac = {}) {
    const c = this.info.chars;
    const writes = [];
    const put = (key, value) => {
      if (c[key]) {
        const v = typeof value === 'number' && Number.isFinite(c[key].min) ? Math.min(c[key].max ?? value, Math.max(c[key].min, value)) : value;
        writes.push({ aid: c[key].aid, iid: c[key].iid, value: v, key });
      }
    };
    const on = 'on' in patch ? Boolean(patch.on) : Boolean(ac.on);
    const mode = patch.mode ?? ac.mode;
    if (this.info.shape === 'thermostat') {
      if ('on' in patch || 'mode' in patch) {
        put('33', on ? back(THERMO, mode) || 2 : 0);
      }
      if ('targetTemperature' in patch) {
        put('35', Number(patch.targetTemperature));
      }
    } else {
      if ('on' in patch) {
        put('B0', on ? 1 : 0);
      }
      if (this.info.shape === 'heaterCooler') {
        if ('mode' in patch) {
          put('B2', back(COOLER, mode));
        }
        if ('targetTemperature' in patch) {
          put(mode === 'heat' ? '12' : 'D', Number(patch.targetTemperature));
        }
      }
    }
    if (!writes.length) {
      return;
    }
    const body = writes.map(({ aid, iid, value }) => ({ aid, iid, value }));
    try {
      await this.client.write(body);
    } catch (err) {
      if (this.stopped || err.kind === 'refused' || err.kind === 'busy') {
        throw err;
      }
      // A session can look open and be dead (the device restarted or its Wi-Fi blinked): open a fresh one and try once more.
      await this.reopen();
      if (!this.ready) {
        throw err;
      }
      await this.client.write(body);
    }
    writes.forEach((w) => { c[w.key].value = w.value; });
  }
}
