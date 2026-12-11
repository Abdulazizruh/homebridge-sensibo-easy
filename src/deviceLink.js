import { EventEmitter } from 'node:events';
import { COMMAND_GATHER_MS } from './settings.js';
import { DeviceStats } from './stats.js';

/** Polls in a row that may fail before the device shows "No Response". */
const MISSES_ALLOWED = 2;
/** How long after the device is back Sensibo has to report a change it took on the home network while away. */
const CONFIRM_MS = 120_000;

/**
 * One Sensibo device as the plugin holds it: the last thing the account said about it, and the
 * commands on their way. Changes made together are gathered into one command, so the air
 * conditioner beeps once.
 */
/** Parts of the state changed one at a time on the cloud, never as a whole state. */
const ALONE = ['fanLevel', 'swing', 'horizontalSwing', 'light'];

/** How long a command neither way carried waits for its one second try. */
export const RETRY_AFTER_MS = 20_000;

/** A failure that often passes in seconds: no answer, a device off the network. Not: a wrong key, a refusal, a change only the cloud carries. */
function passing(err) {
  if (err?.kind) {
    return err.kind === 'away';
  }
  return !/needs Sensibo's cloud|carried by the cloud only|not ready/.test(String(err?.message));
}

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
    this.confirmMs = deps.confirmMs ?? CONFIRM_MS;
    // A command neither way carried, for a passing reason, is tried once more after this long (0: never).
    this.retryMs = deps.retryMs ?? RETRY_AFTER_MS;
    this.waiting = null; // that command while it waits: {p, real, timer}
    // A change the device took on the home network while Sensibo could not confirm it online: the device may carry
    // it out only once it is back (tried on Air and Air Pro). Kept until Sensibo reports it, newest values only.
    this.unconfirmed = null; // {wanted, since, at, backAt}
    this.reported = null; // the AC state as Sensibo last reported it, before anything of ours is laid over it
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
      this.#stillWanted();
      this.#overlay();
      this.emit('change');
    });
    this.#overlay();
    this.emit('change');
  }

  /** What the device itself says on the home network is newer than what the account says. */
  #overlay() {
    const st = this.mode !== 'cloud' && this.pod ? this.local?.state : null;
    if (!st || this.busy || this.pending || this.waiting) {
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

  /**
   * Why Sensibo cannot confirm the device online right now, or null: it shows the device offline, or Sensibo
   * itself cannot be read (an outage of the home's internet looks like this, and the old "online" means nothing).
   */
  get away() {
    if (!this.cloud || this.mode === 'local' || !this.pod) {
      return null;
    }
    if (this.pod.connectionStatus?.isAlive === false) {
      return 'offline';
    }
    return this.misses > MISSES_ALLOWED ? 'unknown' : null;
  }

  /** For the settings page and the diagnostics report: the change waiting for Sensibo to report it. */
  get unconfirmedView() {
    const u = this.unconfirmed;
    return u ? { change: describeChange(u.wanted), at: u.at, since: u.since } : null;
  }

  /** What the account says now. */
  apply(pod, now = Date.now()) {
    this.sure = pod.acState;
    this.reported = pod.acState ?? null;
    this.#stillWanted();
    const kept = (now < this.holdUntil || this.busy || this.pending || this.waiting) && this.pod ? this.pod.acState : null;
    this.pod = kept ? { ...pod, acState: kept } : pod;
    this.misses = 0;
    this.#overlay();
    this.#sayAlive();
    this.#confirm(now);
    this.emit('change');
  }

  /**
   * Once the device is back, Sensibo's report is compared with what the device took on the home network while it was
   * away. Sensibo may first report the state from before; so a difference is said only if it is still there after a
   * while. What the Home app shows is not touched here: it follows what the device itself reports.
   */
  #confirm(now) {
    const u = this.unconfirmed;
    if (!u) {
      return;
    }
    clearTimeout(u.timer);
    if (this.away) {
      u.backAt = null;
      return;
    }
    u.backAt ??= now;
    const raw = this.reported ?? {};
    const name = this.name ?? this.id;
    const when = clock(u.at);
    const differs = Object.keys(u.wanted).filter((k) => !sameAs(k, u.wanted[k], raw));
    if (!differs.length) {
      this.unconfirmed = null;
      this.log.info(`[${name}] Sensibo now reports ${describeChange(u.wanted)}, as the device took it on the home network at ${when} while it was away.`);
      this.emit('change');
      return;
    }
    if (now - u.backAt >= this.confirmMs) {
      this.unconfirmed = null;
      const said = Object.fromEntries(differs.map((k) => [k, k === 'targetTemperature' ? targetC(raw) ?? raw[k] : raw[k]]));
      this.log.warn(`[${name}] Sensibo reports ${describeChange(said)}, not ${describeChange(Object.fromEntries(differs.map((k) => [k, u.wanted[k]])))} that the device took on the home network at ${when} while it was away. The Home app shows what the device itself reports.`);
      this.emit('change');
      return;
    }
    // Looked at again when the time is up, even if no new report comes by then.
    u.timer = setTimeout(() => this.#confirm(Date.now()), Math.max(0, u.backAt + this.confirmMs - now) + 10);
    u.timer.unref?.();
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
      if (this.unconfirmed) {
        clearTimeout(this.unconfirmed.timer);
        this.unconfirmed.backAt = null;
      }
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
    if (this.waiting) {
      this.#dropSecond('a newer command came'); // the newest command decides
    }
    if (!this.pending) {
      this.pending = { patch: {}, waiters: [], timer: null, before: this.ac, madeAt: Date.now() };
    }
    const p = this.pending;
    this.lastBatch = p; // for the caller that answers the Home app before a slow command is done
    Object.assign(p.patch, patch);
    clearTimeout(p.timer);
    p.timer = setTimeout(() => this.#flush(), this.gatherMs);
    // Shown at once, so the tile does not jump back while the command travels.
    this.pod = { ...this.pod, acState: { ...this.ac, ...patch } };
    this.holdUntil = Date.now() + 10_000;
    this.emit('change');
    return new Promise((resolve, reject) => p.waiters.push({ resolve, reject }));
  }

  /** What the device is known to do now, by each way that reports it: to see a change made at the device itself. */
  #real() {
    const pick = (o, keys) => (o ? JSON.stringify(keys.map((k) => o[k] ?? null)) : null);
    return {
      local: this.mode !== 'cloud' && this.local?.ready ? pick(this.local.state, ['on', 'mode', 'targetTemperature']) : null,
      cloud: pick(this.reported, ['on', 'mode', 'targetTemperature', 'fanLevel', 'swing', 'horizontalSwing', 'light']),
    };
  }

  /** A change reported by the device while a command waits for its second try: what was done there stands. */
  #stillWanted() {
    const w = this.waiting;
    if (!w) {
      return;
    }
    const now = this.#real();
    if ((w.real.local && now.local && w.real.local !== now.local) || (w.real.cloud && now.cloud && w.real.cloud !== now.cloud)) {
      this.#dropSecond('the device reported a change meanwhile');
    }
  }

  /** The second try is not made: what is shown goes back to what the device reports, and nothing is sent. */
  #dropSecond(why) {
    const w = this.waiting;
    if (!w) {
      return;
    }
    this.waiting = null;
    clearTimeout(w.timer);
    this.holdUntil = 0;
    if (this.pod) {
      this.pod = { ...this.pod, acState: { ...(this.sure ?? w.p.before) } };
      this.#overlay();
    }
    this.log.info(`[${this.name ?? this.id}] ${describeChange(w.p.patch)} — the second try was dropped: ${why}.`);
    w.p.waiters.forEach((x) => x.resolve());
    this.emit('change');
  }

  #secondTry() {
    const w = this.waiting;
    if (!w) {
      return;
    }
    this.#stillWanted();
    if (!this.waiting) {
      return;
    }
    // The first try's answer was lost, not necessarily the command: the device may have carried it out. So the
    // device is asked first what it does now. Already as asked: nothing is sent. Otherwise: sent. No answer by
    // either way: not sent either, for a second "off" to a remote with one power button would turn it on.
    this.#asked(w.p.patch).then((state) => {
      if (this.waiting !== w) {
        return; // dropped meanwhile: a newer command, a change at the device, a stop
      }
      if (state === 'done') {
        this.waiting = null;
        this.holdUntil = Date.now() + 4_000;
        this.stats.second += 1;
        this.log.info(`[${this.name ?? this.id}] ${describeChange(w.p.patch)}: the device did carry it out at the first try; only its answer was lost. Nothing was sent again.`);
        w.p.waiters.forEach((x) => x.resolve());
        this.emit('change');
        return;
      }
      if (state === 'unknown') {
        this.waiting = null;
        this.holdUntil = 0;
        if (this.pod) {
          this.pod = { ...this.pod, acState: { ...(this.sure ?? w.p.before) } };
          this.#overlay();
        }
        const err = new Error('the device could not be asked what it did with the first try (neither on the home network nor through Sensibo), so the command was not sent again');
        err.change = describeChange(w.p.patch);
        err.unasked = true; // no second try was made
        this.stats.failed += 1;
        w.p.waiters.forEach((x) => x.reject(err));
        this.emit('failed', err);
        this.emit('change');
        return;
      }
      this.waiting = null;
      this.busy += 1;
      this.chain = this.chain.then(() => this.#send(w.p));
    });
  }

  /**
   * What the device does now, compared with what was asked: 'done', 'not' or 'unknown'. The device itself is
   * asked on the home network; when that does not answer, or for a part it does not carry, Sensibo is asked.
   * @param {object} wanted the change asked for
   */
  async #asked(wanted) {
    const keys = Object.keys(wanted);
    if (this.mode !== 'cloud' && this.local?.ready && this.local.canDo(wanted)) {
      try {
        const st = await this.local.read();
        const known = keys.filter((k) => st[k] !== undefined);
        if (known.length === keys.length || known.some((k) => !sameAs(k, wanted[k], { ...this.ac, ...st }))) {
          return known.every((k) => sameAs(k, wanted[k], { ...this.ac, ...st })) ? 'done' : 'not';
        }
      } catch { /* Sensibo is asked instead */ }
    }
    if (this.mode !== 'local' && this.cloud?.pods) {
      try {
        const pod = (await this.cloud.pods()).find((x) => x.id === this.id);
        // What Sensibo shows counts only when it reaches the device: of one it shows offline, it shows the past.
        if (pod?.acState && pod.connectionStatus?.isAlive !== false) {
          return keys.every((k) => sameAs(k, wanted[k], pod.acState)) ? 'done' : 'not';
        }
      } catch { /* not known */ }
    }
    return 'unknown';
  }

  /** The plugin stops: a command waiting for its second try is dropped, and the log says so. */
  stop() {
    this.stopped = true;
    this.#dropSecond('the plugin stopped');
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
            try {
              await this.local.set(p.patch, p.before);
            } catch (again) {
              // Neither way carried it: the line gives both reasons.
              again.message = `${String(err.message).replace(/\.$/, '')}; and the home network did not take it (${again.message})`;
              throw again;
            }
            viaLocal = true;
            this.lastRoute = 'home network';
            localWhy = null;
            this.log.info(`[${this.name ?? this.id}] the cloud did not take it (${err.message}); sent on the home network instead.`);
          } else {
            // Both ways were tried: the line says why each did not carry it, not only the last one.
            if (localWhy && !/speed test/.test(localWhy) && err.kind !== 'key') {
              err.message = `${String(err.message).replace(/\.$/, '')}; before that, ${localWhy}`;
            }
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
      const gone = viaLocal ? this.away : null;
      const away = gone === 'offline'
        ? '; Sensibo\'s cloud shows the device offline, so it may carry this out only once it is back online'
        : gone === 'unknown' ? '; Sensibo cannot be reached to confirm the device is online, so it may carry this out only once the internet is back' : '';
      this.log.info(`[${this.name ?? this.id}] sent: ${describeChange(p.patch)} (${took.toFixed(1)} s, ${viaLocal ? `home network${away}` : `cloud${localWhy ? `; ${localWhy}` : ''}`}${p.second ? `; at the second try, ${Math.round((Date.now() - p.madeAt) / 1000)} s after it was asked` : p.answeredMs ? `; the Home app was answered after ${p.answeredMs / 1000} s` : ''}).`);
      if (p.second) {
        this.stats.second += 1;
      }
      if (turn) {
        const route = viaLocal ? 'local' : 'cloud';
        if (route === turn) {
          void speed.follow({ cloud: this.cloud, id: this.id, name: this.name ?? this.id, change: describeChange(p.patch), route, lastId, t0, acceptedAt: speed.now() }).catch(() => {});
        } else {
          // Its turn's way did not take it and the other one did: a refusal for its way, and no time for the other.
          speed.refuse(turn);
        }
      }
      this.#track(p.patch, gone);
      this.sure = { ...(this.sure ?? p.before), ...confirmed };
      if (newest()) {
        this.pod = { ...this.pod, acState: { ...this.ac, ...confirmed } };
        this.holdUntil = Date.now() + 4_000;
      }
      p.waiters.forEach((w) => w.resolve());
    } catch (err) {
      if (turn) {
        speed.refuse(turn); // counted as refused for its way; the next command may be timed
      }
      if (!p.second && this.retryMs > 0 && !this.stopped && newest() && passing(err)) {
        // Neither way carried it, for a reason that often passes in seconds (a device off the network for a
        // moment, Sensibo not answering): tried once more, the same way, after a short wait. What is shown stays
        // as asked until then. A newer command, a change made at the device meanwhile, or a stop drops the try.
        p.second = true;
        this.log.info(`[${this.name ?? this.id}] ${describeChange(p.patch)} — not done yet (${String(err.message).replace(/\.$/, '')}). Trying once more in ${this.retryMs / 1000} s; the tile stays as asked until then.`);
        const timer = setTimeout(() => this.#secondTry(), this.retryMs); // cleared by stop()
        this.waiting = { p, real: this.#real(), timer };
      } else {
        if (newest()) {
          // Refused: what is shown goes back to what is known to be true.
          this.holdUntil = 0;
          this.pod = { ...this.pod, acState: { ...(this.sure ?? p.before) } };
        }
        err.change = describeChange(p.patch);
        err.second = Boolean(p.second);
        this.stats.failed += 1;
        p.waiters.forEach((w) => w.reject(err));
        this.emit('failed', err);
      }
    }
    this.busy -= 1;
    this.emit('change');
    if (this.usedCloud && !this.busy) {
      this.usedCloud = false;
      this.emit('sent');
    }
  }

  /** Keeps a change taken on the home network while away, newest values only; a later change sent normally replaces it. */
  #track(patch, gone) {
    const values = Object.fromEntries(Object.entries(patch).filter(([k]) => k !== 'temperatureUnit'));
    if (gone) {
      const u = this.unconfirmed ?? { wanted: {}, since: Date.now() };
      clearTimeout(u.timer);
      Object.assign(u.wanted, values);
      u.at = Date.now();
      u.backAt = null;
      this.unconfirmed = u;
      return;
    }
    if (this.unconfirmed) {
      for (const k of Object.keys(values)) {
        delete this.unconfirmed.wanted[k];
      }
      if (!Object.keys(this.unconfirmed.wanted).length) {
        clearTimeout(this.unconfirmed.timer);
        this.unconfirmed = null;
      }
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

/** Water vapour pressure of saturated air at a temperature in °C (Magnus formula), in hPa. */
function saturation(t) {
  return 6.112 * Math.exp((17.62 * t) / (243.12 + t));
}

const LOG_WORDS = { fanLevel: 'fan', swing: 'swing', horizontalSwing: 'left-right swing', light: 'light' };

/** Whether Sensibo's report holds what was asked for one part. */
function sameAs(key, wanted, ac) {
  if (key === 'targetTemperature') {
    // Compared in the unit Sensibo reports, as the device rounds it: a Fahrenheit remote holds whole degrees
    // Fahrenheit, a Celsius one its own steps, so 23.5° is never taken for 24°.
    const t = Number(ac?.targetTemperature);
    if (!Number.isFinite(t)) {
      return false;
    }
    return ac.temperatureUnit === 'F' ? Math.round((Number(wanted) * 9) / 5 + 32) === Math.round(t) : Math.abs(t - Number(wanted)) < 0.05;
  }
  if (key === 'on') {
    return Boolean(ac?.on) === Boolean(wanted);
  }
  return ac?.[key] === wanted;
}

function clock(at) {
  return new Date(at).toTimeString().slice(0, 5);
}

/** A change in a few words for the log, for example "on, cool, 24°". */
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
