import { EventEmitter } from 'node:events';
import { COMMAND_GATHER_MS } from './settings.js';

/** Polls in a row that may fail before the device shows "No Response". */
const MISSES_ALLOWED = 2;

/**
 * One Sensibo device as the plugin holds it: the last thing the account said about it, and the
 * commands on their way. Changes made together are gathered into one command, so the air
 * conditioner beeps once.
 */
export class DeviceLink extends EventEmitter {
  /** @param {string} id @param {{cloud: import('./sensiboCloud.js').SensiboCloud, log: any, gatherMs?: number}} deps */
  constructor(id, deps) {
    super();
    this.id = id;
    this.cloud = deps.cloud;
    this.log = deps.log;
    this.gatherMs = deps.gatherMs ?? COMMAND_GATHER_MS;
    this.pod = null;
    this.misses = 0;
    this.pending = null; // {patch, timer, waiters}
    this.holdUntil = 0; // an answer older than our own command is not shown over it
  }

  get reachable() {
    return Boolean(this.pod) && this.misses <= MISSES_ALLOWED && this.pod.connectionStatus?.isAlive !== false;
  }

  get ac() {
    return this.pod?.acState ?? {};
  }

  /** What the account says now. */
  apply(pod, now = Date.now()) {
    const kept = now < this.holdUntil && this.pod ? this.pod.acState : null;
    this.pod = kept ? { ...pod, acState: kept } : pod;
    this.misses = 0;
    this.emit('change');
  }

  /** The account could not be read this time. */
  missed() {
    this.misses += 1;
    if (this.misses === MISSES_ALLOWED + 1) {
      this.emit('change');
    }
  }

  /**
   * Change part of the air conditioner's state. Resolves when Sensibo accepted the command.
   * @param {Record<string, any>} patch for example {on: true, mode: 'cool', targetTemperature: 23}
   */
  setAc(patch) {
    if (!this.pod) {
      return Promise.reject(new Error('not ready'));
    }
    if (!this.pending) {
      this.pending = { patch: {}, waiters: [], timer: null };
    }
    const p = this.pending;
    Object.assign(p.patch, patch);
    clearTimeout(p.timer);
    p.timer = setTimeout(() => this.#send(), this.gatherMs);
    // Shown at once, so the tile does not jump back while the command travels.
    this.pod = { ...this.pod, acState: { ...this.ac, ...patch } };
    this.holdUntil = Date.now() + 10_000;
    this.emit('change');
    return new Promise((resolve, reject) => p.waiters.push({ resolve, reject }));
  }

  async #send() {
    const p = this.pending;
    this.pending = null;
    const before = this.ac;
    const wanted = { ...before, ...p.patch };
    const acState = cleanState(wanted, this.pod);
    try {
      const result = await this.cloud.setAcState(this.id, acState);
      if (result?.acState) {
        this.pod = { ...this.pod, acState: { ...this.ac, ...result.acState } };
      }
      this.holdUntil = Date.now() + 4_000;
      p.waiters.forEach((w) => w.resolve());
    } catch (err) {
      this.holdUntil = 0;
      p.waiters.forEach((w) => w.reject(err));
      this.emit('failed', err);
    }
    this.emit('change');
    this.emit('sent');
  }

  /** A command that is not part of the AC state (Climate React, timer, filter…). `after` adjusts what is shown. */
  async run(call, after) {
    await call(this.cloud);
    if (after && this.pod) {
      this.pod = after(this.pod);
      this.emit('change');
    }
    this.emit('sent');
  }
}

/**
 * The state as Sensibo accepts it: only what the chosen mode supports, with values the mode has.
 * A fan level or a swing position the new mode lacks falls back to one it has.
 */
export function cleanState(state, pod) {
  const mode = pod?.remoteCapabilities?.modes?.[state.mode];
  const out = { on: Boolean(state.on), mode: state.mode };
  if (!mode) {
    return { ...state, on: Boolean(state.on) };
  }
  const pick = (key, list) => {
    if (!list?.length) {
      return;
    }
    out[key] = list.includes(state[key]) ? state[key] : (list.includes('auto') ? 'auto' : list[0]);
  };
  pick('fanLevel', mode.fanLevels);
  pick('swing', mode.swing);
  pick('horizontalSwing', mode.horizontalSwing);
  pick('light', mode.light);
  const unit = mode.temperatures?.C?.values?.length ? 'C' : mode.temperatures?.F?.values?.length ? 'F' : null;
  if (unit) {
    const values = mode.temperatures[unit].values;
    let t = Number(state.targetTemperature);
    if (state.temperatureUnit && state.temperatureUnit !== unit && Number.isFinite(t)) {
      t = unit === 'C' ? ((t - 32) * 5) / 9 : (t * 9) / 5 + 32;
    }
    if (!Number.isFinite(t)) {
      t = values[Math.floor(values.length / 2)];
    }
    out.targetTemperature = values.reduce((best, v) => (Math.abs(v - t) < Math.abs(best - t) ? v : best), values[0]);
    out.temperatureUnit = unit;
  }
  return out;
}

/** The target temperature of a state in °C, whatever unit the device keeps. */
export function targetC(ac) {
  const t = Number(ac?.targetTemperature);
  if (!Number.isFinite(t)) {
    return null;
  }
  return ac.temperatureUnit === 'F' ? Math.round((((t - 32) * 5) / 9) * 2) / 2 : t;
}
