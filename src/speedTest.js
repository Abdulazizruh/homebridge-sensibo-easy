/**
 * Speed test for "Local first": commands take turns between the home network and Sensibo's cloud, and
 * each one is timed from the moment it leaves the plugin until Sensibo's history shows it done. A command
 * sent on the home network first appears there as Pending and turns to Success once carried out, so the
 * test waits for the final word. Sensibo limits how often it may be asked, so one command is followed at
 * a time and the history is read once a second.
 */
export class SpeedTest {
  constructor(log, options = {}) {
    this.log = log;
    this.pollMs = options.pollMs ?? 1000;
    this.giveUpMs = options.giveUpMs ?? 20_000;
    this.now = options.now ?? (() => performance.now());
    this.wait = options.wait ?? ((ms) => new Promise((r) => setTimeout(r, ms).unref?.()));
    this.samples = { local: [], cloud: [] };
    // Every timed command per way, and the ones Sensibo did not show done: a middle value alone would hide them.
    this.tries = { local: 0, cloud: 0 };
    this.failed = { local: 0, cloud: 0 };
    this.turn = 0;
    this.busy = false;
    this.doneSaid = false;
  }

  /** Which way the next command goes: the two take turns. */
  pick() {
    return this.turn++ % 2 === 0 ? 'local' : 'cloud';
  }

  /**
   * The newest entry in the device's history before the command, or undefined when this command is not
   * timed (another one is still being followed, or the history cannot be read).
   */
  async before(cloud, id) {
    if (this.busy) {
      return undefined;
    }
    try {
      const list = await cloud.recentAcStates(id, 1);
      this.busy = true;
      return list[0]?.id ?? null;
    } catch {
      return undefined;
    }
  }

  /** Waits for Sensibo to show the command done, then logs and keeps its time. */
  async follow({ cloud, id, name, change, route, lastId, t0, acceptedAt }) {
    this.tries[route] += 1;
    try {
      const done = await this.#follow({ cloud, id, name, change, route, lastId, t0, acceptedAt });
      if (done === null) {
        this.failed[route] += 1;
      } else if (done === undefined) {
        this.tries[route] -= 1; // mixed with another change: neither a time nor a failure
      }
      return done ?? null;
    } finally {
      this.busy = false;
    }
  }

  async #follow({ cloud, id, name, change, route, lastId, t0, acceptedAt }) {
    const accepted = (acceptedAt - t0) / 1000;
    let seenAt = null; // when Sensibo first showed the command, still pending
    let mine = null;
    while (this.now() - t0 < this.giveUpMs) {
      await this.wait(this.pollMs);
      let list;
      try {
        list = await cloud.recentAcStates(id, 5);
      } catch {
        continue;
      }
      // Newest first: the command is the oldest entry after the one seen before it.
      const at = lastId ? list.findIndex((e) => e.id === lastId) : list.length;
      const newer = list.slice(0, at === -1 ? list.length : at);
      if (!mine && newer.length > 1) {
        // Two changes arrived together (the remote or the Sensibo app as well): which one is this command's is
        // not known, so it is not counted rather than timed against someone else's change.
        this.log.info(`Speed test · ${name}: ${change} — ${label(route)}: another change reached Sensibo at the same moment; this one is not counted.`);
        return undefined;
      }
      const entry = mine ? list.find((e) => e.id === mine) : newer.at(-1);
      if (!entry) {
        continue;
      }
      mine = entry.id;
      seenAt ??= this.now();
      if (entry.status === 'Pending' || entry.status === 'InProgress') {
        continue;
      }
      const done = (this.now() - t0) / 1000;
      if (entry.status && entry.status !== 'Success') {
        this.log.warn(`Speed test · ${name}: ${change} — ${label(route)}: Sensibo shows it as ${entry.status}${entry.failureReason ? ` (${entry.failureReason})` : ''}.`);
        return null;
      }
      this.samples[route].push(done);
      const pending = route === 'local' ? `, reached Sensibo in ${secs((seenAt - t0) / 1000)}` : '';
      this.log.info(`Speed test · ${name}: ${change} — ${label(route)}: accepted in ${secs(accepted)}${pending}, done in ${secs(done)}.`);
      this.#sum();
      return done;
    }
    this.log.warn(`Speed test · ${name}: ${change} — ${label(route)}: ${mine ? 'still pending at Sensibo' : 'Sensibo shows nothing'} after ${this.giveUpMs / 1000} s.`);
    return null;
  }

  /** {local: {n, median}, cloud: {n, median}} for the heartbeat and the diagnostics report. */
  report() {
    const one = (route) => ({ n: this.samples[route].length, median: median(this.samples[route]), tries: this.tries[route], failed: this.failed[route] });
    return { local: one('local'), cloud: one('cloud') };
  }

  #sum() {
    const { local, cloud } = this.report();
    if (!local.n || !cloud.n || local.n !== cloud.n) {
      return;
    }
    const enough = local.n >= 10;
    const way = (r) => `${secs(r.median)}, ${r.n} of ${r.tries} done`;
    this.log.info(`Speed test so far (${local.n} each): home network ${way(local)}, cloud ${way(cloud)} (middle value of those done).${enough && !this.doneSaid ? ' Enough to compare; the test can be switched off in the settings.' : ''}`);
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
