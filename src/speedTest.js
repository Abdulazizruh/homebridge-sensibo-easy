/**
 * Speed test for "Local first": commands take turns between the home network and Sensibo's cloud, and
 * each one is timed from the moment it leaves the plugin until Sensibo records the new state in the
 * device's history. Being accepted is fast either way; being recorded is the closest sign the plugin
 * can see that the device carried the command out.
 */
export class SpeedTest {
  constructor(log, options = {}) {
    this.log = log;
    this.pollMs = options.pollMs ?? 250;
    this.giveUpMs = options.giveUpMs ?? 12_000;
    this.now = options.now ?? (() => performance.now());
    this.wait = options.wait ?? ((ms) => new Promise((r) => setTimeout(r, ms).unref?.()));
    this.samples = { local: [], cloud: [] };
    this.turn = 0;
    this.doneSaid = false;
  }

  /** Which way the next command goes: the two take turns. */
  pick() {
    return this.turn++ % 2 === 0 ? 'local' : 'cloud';
  }

  /** The newest entry in the device's history before the command, or undefined when it cannot be read. */
  async before(cloud, id) {
    try {
      return (await cloud.lastAcState(id))?.id ?? null;
    } catch {
      return undefined;
    }
  }

  /** Waits for Sensibo to record the command, then logs and keeps its time. */
  async follow({ cloud, id, name, change, route, lastId, t0, acceptedAt }) {
    const accepted = (acceptedAt - t0) / 1000;
    while (this.now() - t0 < this.giveUpMs) {
      await this.wait(this.pollMs);
      let entry;
      try {
        entry = await cloud.lastAcState(id);
      } catch {
        continue;
      }
      if (!entry || entry.id === lastId) {
        continue;
      }
      const recorded = (this.now() - t0) / 1000;
      if (entry.status && entry.status !== 'Success') {
        this.log.warn(`Speed test · ${name}: ${change} — ${label(route)}: Sensibo recorded it as ${entry.status}${entry.failureReason ? ` (${entry.failureReason})` : ''}.`);
        return null;
      }
      this.samples[route].push(recorded);
      this.log.info(`Speed test · ${name}: ${change} — ${label(route)}: accepted in ${secs(accepted)}, recorded by Sensibo in ${secs(recorded)}.`);
      this.#sum();
      return recorded;
    }
    this.log.warn(`Speed test · ${name}: ${change} — ${label(route)}: Sensibo recorded nothing within ${this.giveUpMs / 1000} s.`);
    return null;
  }

  /** {local: {n, median}, cloud: {n, median}} for the heartbeat and the diagnostics report. */
  report() {
    const one = (list) => ({ n: list.length, median: median(list) });
    return { local: one(this.samples.local), cloud: one(this.samples.cloud) };
  }

  #sum() {
    const { local, cloud } = this.report();
    if (!local.n || !cloud.n || local.n !== cloud.n) {
      return;
    }
    const enough = local.n >= 10;
    this.log.info(`Speed test so far (${local.n} each): home network ${secs(local.median)}, cloud ${secs(cloud.median)} (middle value).${enough && !this.doneSaid ? ' Enough to compare; the test can be switched off in the settings.' : ''}`);
    if (enough) {
      this.doneSaid = true;
    }
  }
}

function label(route) {
  return route === 'local' ? 'home network' : 'cloud';
}

function secs(s) {
  return s === null ? '?' : `${s.toFixed(1)} s`;
}

export function median(list) {
  if (!list.length) {
    return null;
  }
  const s = [...list].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
