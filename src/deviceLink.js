import { EventEmitter } from 'node:events';
import { COMMAND_GATHER_MS } from './settings.js';
import { DeviceStats } from './stats.js';

/** Polls in a row that may fail before the device shows "No Response". */
const MISSES_ALLOWED = 2;

/**
 * One Sensibo device as the plugin holds it: the last thing the account said about it, and the
 * commands on their way. Changes made together are gathered into one command, so the air
 * conditioner beeps once.
 */
/** Parts of the state changed one at a time on the cloud, never as a whole state. */
const ALONE = ['fanLevel', 'swing', 'horizontalSwing', 'light'];

export class DeviceLink extends EventEmitter {
  /** @param {string} id @param {{cloud: import('./sensiboCloud.js').SensiboCloud, log: any, gatherMs?: number}} deps */
  constructor(id, deps) {
    super();
    this.id = id;
    this.cloud = deps.cloud;
    this.log = deps.log;
    this.gatherMs = deps.gatherMs ?? COMMAND_GATHER_MS;
    this.mode = deps.mode ?? 'cloud'; // cloud | hybrid | local
    this.local = null; // the link on the home network, when the device has one
    this.pod = null;
    this.misses = 0;
    this.pending = null; // {patch, timer, waiters}
    this.holdUntil = 0; // an answer older than our own command is not shown over it
    this.sure = null; // the last state known to be true: what is shown falls back to it when a command is refused
    this.seq = 0; // commands are numbered, sent one after the other, and only the newest decides what is shown
    this.chain = Promise.resolve();
    this.busy = 0;
    this.speed = deps.speed ?? (() => null); // the speed test, while it is switched on
    this.stats = new DeviceStats(); // for the daily account in the log
  }

  /**
   * Whether a value may be shown or a command taken. 'basic' is power, mode and temperature, which a
   * local link carries; 'cloud' is everything that only Sensibo's cloud knows.
   */
  ok(scope) {
    if (scope === 'basic' || this.mode === 'cloud') {
      return this.reachable;
    }
    return this.mode === 'hybrid' && this.cloudOk;
  }

  get cloudOk() {
    return Boolean(this.pod) && this.misses <= MISSES_ALLOWED && this.pod.connectionStatus?.isAlive !== false;
  }

  get localOk() {
    return Boolean(this.pod) && Boolean(this.local?.ready);
  }

  get reachable() {
    return this.mode === 'local' ? this.localOk : this.mode === 'hybrid' ? this.cloudOk || this.localOk : this.cloudOk;
  }

  /** Attaches (or removes, with null) the link on the home network. */
  setLocal(local) {
    if (this.local === local) {
      return;
    }
    this.local?.removeAllListeners('change');
    this.local = local;
    local?.on('change', () => {
      this.#overlay();
      this.emit('change');
    });
    this.#overlay();
    this.emit('change');
  }

  /** What the device itself says on the home network is newer than what the account says. */
  #overlay() {
    const st = this.mode !== 'cloud' && this.pod ? this.local?.state : null;
    if (!st || this.busy || this.pending) {
      return;
    }
    const ac = { ...this.pod.acState };
    if ('on' in st) {
      ac.on = st.on;
    }
    if (st.mode && (st.on || !ac.mode)) {
      ac.mode = st.mode;
    }
    if ('targetTemperature' in st && (this.mode === 'local' || st.on)) {
      ac.targetTemperature = st.targetTemperature;
      ac.temperatureUnit = 'C';
    }
    // Readings: Sensibo's own figures (with the owner's correction applied, as the Sensibo app shows them)
    // are the truth while the cloud answers. The device's HomeKit readings carry no correction, so they
    // stand in only when the cloud is away, and then with the correction kept at Sensibo added to them.
    const measurements = { ...this.pod.measurements };
    if (this.mode === 'local' || !this.cloudOk) {
      const cal = this.pod.sensorsCalibration ?? {};
      const dT = Number(cal.temperature) || 0;
      const dH = Number(cal.humidity) || 0;
      if ('temperature' in st) {
        measurements.temperature = Math.round((st.temperature + dT) * 10) / 10;
      }
      if ('humidity' in st) {
        // As Sensibo does: the same air at the corrected temperature holds a different relative humidity.
        const rh = 'temperature' in st && dT ? st.humidity * (saturation(st.temperature) / saturation(st.temperature + dT)) : st.humidity;
        measurements.humidity = Math.min(100, Math.max(0, Math.round(rh + dH)));
      }
    }
    this.pod = { ...this.pod, acState: ac, measurements };
    this.sure = { ...(this.sure ?? {}), ...ac };
  }

  get ac() {
    return this.pod?.acState ?? {};
  }

  /** What the account says now. */
  apply(pod, now = Date.now()) {
    this.sure = pod.acState;
    const kept = (now < this.holdUntil || this.busy || this.pending) && this.pod ? this.pod.acState : null;
    this.pod = kept ? { ...pod, acState: kept } : pod;
    this.misses = 0;
    this.#overlay();
    this.#sayAlive();
    this.emit('change');
  }

  /**
   * Says once when Sensibo's cloud starts or stops reaching the device. Without it, parts that need the cloud
   * (feels-like, fan speed, air quality) turn to No Response in the Home app with nothing in the log to say why.
   */
  #sayAlive() {
    // Only where the home network keeps the device answering: otherwise the whole tile stops answering, and the
    // platform's own line about that says it.
    const alive = this.pod?.connectionStatus?.isAlive !== false;
    const name = this.name ?? this.id;
    if (!alive && !this.aliveSaid && this.mode === 'hybrid' && this.local?.ready) {
      this.aliveSaid = true;
      this.log.warn(`[${name}] Sensibo's cloud shows the device offline: it cannot reach Sensibo right now. Power, mode and temperature still go on the home network, though the device may carry them out only once it is back; the parts that need the cloud (feels-like, fan speed, air quality and the like) show No Response until then.`);
    } else if (alive && this.aliveSaid) {
      this.aliveSaid = false;
      this.log.info(`[${name}] Sensibo's cloud reaches the device again.`);
    }
  }


  /**
   * New readings alone (temperature, humidity, a room sensor). They say nothing about the air conditioner's
   * state, so what is known to be true about it is left exactly as it was.
   * @param {(pod: object) => object} update returns the device with the new readings in place
   */
  measured(update) {
    if (!this.pod) {
      return;
    }
    const acState = this.pod.acState;
    this.pod = { ...update(this.pod), acState };
    this.#overlay();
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
      this.pending = { patch: {}, waiters: [], timer: null, before: this.ac };
    }
    const p = this.pending;
    Object.assign(p.patch, patch);
    clearTimeout(p.timer);
    p.timer = setTimeout(() => this.#flush(), this.gatherMs);
    // Shown at once, so the tile does not jump back while the command travels.
    this.pod = { ...this.pod, acState: { ...this.ac, ...patch } };
    this.holdUntil = Date.now() + 10_000;
    this.emit('change');
    return new Promise((resolve, reject) => p.waiters.push({ resolve, reject }));
  }

  #flush() {
    const p = this.pending;
    this.pending = null;
    p.seq = ++this.seq;
    p.wanted = { ...this.ac }; // everything asked for so far, this change included
    this.busy += 1;
    // One after the other: a second command never overtakes the first on its way to the device.
    this.chain = this.chain.then(() => this.#send(p));
  }

  async #send(p) {
    const newest = () => p.seq === this.seq && !this.pending;
    const startedAt = Date.now();
    const speed = this.speed();
    let turn = null; // the speed test's way for this command, when it is timed
    try {
      let viaLocal = false;
      let localWhy = null; // why the home network did not carry this command, when it did not
      // Speed test: a command both ways could carry goes one way or the other in turn, and is timed.
      const onlyLight = Object.keys(p.patch).length === 1 && 'light' in p.patch;
      let lastId;
      let t0 = 0;
      if (speed && this.mode === 'hybrid' && this.cloud && this.cloudOk && this.local?.ready && this.local.canDo(p.patch) && !onlyLight) {
        lastId = await speed.before(this.cloud, this.id);
        turn = lastId === undefined ? null : speed.pick();
        if (turn) {
          t0 = speed.now();
        }
      }
      if (turn === 'cloud') {
        localWhy = 'speed test: this one goes through the cloud for comparison';
      } else if (this.mode !== 'cloud' && this.local?.canDo(p.patch)) {
        try {
          await this.local.set(p.patch, p.before);
          viaLocal = true;
        } catch (err) {
          if (this.mode === 'local') {
            throw err;
          }
          localWhy = `the home network did not take it (${err.message})`;
        }
      } else if (this.mode !== 'cloud' && this.local) {
        localWhy = this.local.ready ? 'this change is carried by the cloud only' : 'the link on the home network is not answering';
      }
      this.lastRoute = viaLocal ? 'home network' : null;
      let confirmed = p.patch;
      if (!viaLocal) {
        if (this.mode === 'local' || !this.cloud) {
          throw new Error(localWhy ?? 'this change needs Sensibo\'s cloud');
        }
        if (this.pod?.connectionStatus?.isAlive === false) {
          // Sensibo would only keep the command for a device it cannot reach: say so instead of pretending it went.
          throw new Error(`Sensibo's cloud cannot reach the device (it shows as offline there)${localWhy ? `, and ${localWhy}` : ''}`);
        }
        this.lastRoute = 'cloud';
        const full = cleanState(p.wanted, this.pod);
        // A part this mode does not have on this remote (no fan speed in Dry on some, say) is not sent at all:
        // Sensibo would refuse it, and the slider goes back to what is true.
        const modeCaps = this.pod?.remoteCapabilities?.modes?.[full.mode];
        const LIST = { fanLevel: 'fanLevels', swing: 'swing', horizontalSwing: 'horizontalSwing', light: 'light' };
        const keys = Object.keys(p.patch).filter((k) => {
          if (k === 'temperatureUnit') {
            return false;
          }
          if (modeCaps && LIST[k] && !(modeCaps[LIST[k]] ?? []).length && Object.keys(p.patch).every((x) => ALONE.includes(x) || x === 'temperatureUnit')) {
            this.log.info(`[${this.name ?? this.id}] ${full.mode} takes no ${k === 'fanLevel' ? 'fan speed' : k === 'light' ? 'light setting' : 'swing'} on this remote; nothing was sent.`);
            return false;
          }
          return true;
        });
        if (!keys.length) {
          this.lastRoute = null;
          if (newest()) {
            this.holdUntil = 0;
            this.pod = { ...this.pod, acState: { ...(this.sure ?? p.before) } };
          }
          p.waiters.forEach((w) => w.resolve());
          if (turn) {
            speed.busy = false;
          }
          this.busy -= 1;
          this.emit('change');
          return;
        }
        let result;
        try {
          if (keys.length && keys.every((k) => ALONE.includes(k))) {
            // The fan, the swings and the light are changed one part at a time, as Sensibo's own apps do: Sensibo
            // keeps the rest of the state as it knows it. A whole state built from what is shown here could
            // carry an old "off" (or an old mode) and switch the unit off when only the fan was moved.
            for (const k of keys) {
              const value = k === 'light' ? p.patch.light : full[k] ?? p.patch[k];
              if (value !== p.patch[k]) {
                // The mode does not offer what was asked: the nearest it does goes, and the log says so.
                this.log.info(`[${this.name ?? this.id}] ${k === 'fanLevel' ? 'fan' : k} ${p.patch[k]} is not offered in ${full.mode ?? 'this mode'}; ${value} is sent instead.`);
              }
              result = await this.cloud.setAcProperty(this.id, k, value);
            }
          } else {
            result = await this.cloud.setAcState(this.id, full);
          }
        } catch (err) {
          // The cloud did not take it, and the home network can: it goes that way instead of failing.
          if (this.mode === 'hybrid' && this.local?.ready && this.local.canDo(p.patch) && err.kind !== 'key') {
            await this.local.set(p.patch, p.before);
            viaLocal = true;
            this.lastRoute = 'home network';
            localWhy = null;
            this.log.info(`[${this.name ?? this.id}] the cloud did not take it (${err.message}); sent on the home network instead.`);
          } else {
            throw err;
          }
        }
        if (!viaLocal) {
          confirmed = result?.acState ?? (keys.every((k) => ALONE.includes(k))
            ? Object.fromEntries(keys.map((k) => [k, k === 'light' ? p.patch.light : full[k] ?? p.patch[k]])) : full);
          this.usedCloud = true;
        }
      }
      // One short line per command, so the log shows what was asked and which way it went.
      // As in the Samsung plugin: what was sent, how long it took, and which way it went.
      const took = (Date.now() - startedAt) / 1000;
      this.stats.command(took);
      // The device takes a command on the home network even when it cannot reach Sensibo, and then may not carry it
      // out (tried on Air and Air Pro): when the cloud shows it offline, the line says so instead of reading as done.
      const away = viaLocal && this.pod?.connectionStatus?.isAlive === false
        ? '; Sensibo\'s cloud shows the device offline, so it may carry this out only once it is back online' : '';
      this.log.info(`[${this.name ?? this.id}] sent: ${describeChange(p.patch)} (${took.toFixed(1)} s, ${viaLocal ? `home network${away}` : `cloud${localWhy ? `; ${localWhy}` : ''}`}).`);
      if (turn) {
        const route = viaLocal ? 'local' : 'cloud';
        void speed.follow({ cloud: this.cloud, id: this.id, name: this.name ?? this.id, change: describeChange(p.patch), route, lastId, t0, acceptedAt: speed.now() }).catch(() => {});
      }
      this.sure = { ...(this.sure ?? p.before), ...confirmed };
      if (newest()) {
        this.pod = { ...this.pod, acState: { ...this.ac, ...confirmed } };
        this.holdUntil = Date.now() + 4_000;
      }
      p.waiters.forEach((w) => w.resolve());
    } catch (err) {
      if (turn) {
        speed.busy = false; // not timed: the next command may be
      }
      if (newest()) {
        // Refused: what is shown goes back to what is known to be true.
        this.holdUntil = 0;
        this.pod = { ...this.pod, acState: { ...(this.sure ?? p.before) } };
      }
      err.change = describeChange(p.patch);
      this.stats.failed += 1;
      p.waiters.forEach((w) => w.reject(err));
      this.emit('failed', err);
    }
    this.busy -= 1;
    this.emit('change');
    if (this.usedCloud && !this.busy) {
      this.usedCloud = false;
      this.emit('sent');
    }
  }

  /** A command that is not part of the AC state (Climate React, timer, filter…). `after` adjusts what is shown. */
  async run(call, after) {
    if (this.mode === 'local' || !this.cloud) {
      throw new Error('this change needs Sensibo\'s cloud');
    }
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
    out[key] = list.includes(state[key]) ? state[key] : key === 'fanLevel' ? nearestFan(list, state[key]) : (list.includes('auto') ? 'auto' : list[0]);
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

const FAN_LADDER = ['quiet', 'low', 'medium_low', 'medium', 'medium_high', 'high', 'strong', 'auto'];

/**
 * The speed a mode offers nearest to the one asked for (Dry often has Low alone, the Fan mode no Auto):
 * nearest on the ladder from Quiet up to Auto, a tie going to the stronger one.
 */
export function nearestFan(list, wanted) {
  const at = (l) => (FAN_LADDER.includes(l) ? FAN_LADDER.indexOf(l) : FAN_LADDER.indexOf('medium'));
  const w = at(wanted);
  return list.reduce((best, l) => (Math.abs(at(l) - w) <= Math.abs(at(best) - w) ? l : best), list[0]);
}

/** The target temperature of a state in °C, whatever unit the device keeps. */
export function targetC(ac) {
  const t = Number(ac?.targetTemperature);
  if (!Number.isFinite(t)) {
    return null;
  }
  return ac.temperatureUnit === 'F' ? Math.round((((t - 32) * 5) / 9) * 2) / 2 : t;
}

/** A change in a few words for the log, for example "on, cool, 24°". */
/** Water vapour pressure of saturated air at a temperature in °C (Magnus formula), in hPa. */
function saturation(t) {
  return 6.112 * Math.exp((17.62 * t) / (243.12 + t));
}

const LOG_WORDS = { fanLevel: 'fan', swing: 'swing', horizontalSwing: 'left-right swing', light: 'light' };

export function describeChange(patch) {
  const parts = [];
  if ('on' in patch) {
    parts.push(patch.on ? 'on' : 'off');
  }
  if (patch.mode) {
    parts.push(patch.mode);
  }
  if ('targetTemperature' in patch) {
    parts.push(`${patch.targetTemperature}°`);
  }
  for (const [k, v] of Object.entries(patch)) {
    if (!['on', 'mode', 'targetTemperature', 'temperatureUnit'].includes(k)) {
      parts.push(`${LOG_WORDS[k] ?? k} ${v}`);
    }
  }
  return parts.join(', ') || 'change';
}
