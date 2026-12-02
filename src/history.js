import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
let factory = null;

/**
 * Temperature and humidity history for the Eve app. One entry every ten minutes, kept in this
 * plugin's own folder. Uses the vendored fakegato-history (MIT) with its timer off, so nothing
 * runs in the background except this plugin's own tick.
 */
export class History {
  /** @param {{api: any, accessory: any, log: any, dir: string, id: string, withCo2: boolean}} deps */
  constructor(deps) {
    factory ??= require('./vendor/fakegato/fakegato-history.js')(deps.api);
    const quiet = { debug() {}, info() {}, warn: (...a) => deps.log.debug?.(...a), error: (...a) => deps.log.debug?.(...a) };
    this.kind = deps.withCo2 ? 'room' : 'weather';
    this.gato = new factory(this.kind, deps.accessory, { storage: 'fs', path: deps.dir, filename: `${deps.id}.json`, disableTimer: true, log: quiet });
    this.service = deps.accessory.services.find((s) => s.UUID === 'E863F007-079E-48FF-8F27-9C2605A29F52');
    this.lastAt = 0;
  }

  /** Adds an entry unless one was added in the last ten minutes. @returns {boolean} whether it was added */
  add(measurements, now = Date.now()) {
    const temp = Number(measurements?.temperature);
    if (!Number.isFinite(temp) || now - this.lastAt < 9.5 * 60_000) {
      return false;
    }
    this.lastAt = now;
    const humidity = Number(measurements?.humidity) || 0;
    const time = Math.round(now / 1000);
    this.gato.addEntry(this.kind === 'room' ? { time, temp, humidity, ppm: Number(measurements?.co2) || 0 } : { time, temp, humidity, pressure: 0 });
    return true;
  }
}
