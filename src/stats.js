/**
 * What the log says about each device, as in the Samsung plugin: how long each command took, when the
 * device stopped answering and for how long, and once a day a short account of the last 24 hours.
 */
export class DeviceStats {
  constructor() {
    this.reset();
  }

  reset() {
    this.times = []; // seconds each answered command took
    this.losses = 0;
    this.longestGap = 0; // ms
    this.homeDrops = 0;
    this.failed = 0;
    this.second = 0; // commands done at their second try
  }

  command(seconds) {
    this.times.push(seconds);
  }

  gap(ms) {
    this.losses += 1;
    this.longestGap = Math.max(this.longestGap, ms);
  }

  /** One line for the last 24 hours; `downSince` is set while the device is still not answering. */
  summary(downSince = null, now = Date.now()) {
    const parts = [];
    const gap = Math.max(this.longestGap, downSince ? now - downSince : 0);
    parts.push(this.losses || downSince
      ? `${this.losses + (downSince ? 1 : 0)} connection loss${this.losses + (downSince ? 1 : 0) === 1 ? '' : 'es'}, longest gap ${span(gap)}${downSince ? ' (still not answering)' : ''}`
      : 'no connection losses');
    if (this.homeDrops) {
      parts.push(`home-network link renewed ${this.homeDrops} time${this.homeDrops === 1 ? '' : 's'}`);
    }
    if (this.times.length) {
      const avg = this.times.reduce((a, b) => a + b, 0) / this.times.length;
      const slow = this.times.filter((t) => t >= 2).length;
      parts.push(`commands answered: ${this.times.length}, on average in ${avg.toFixed(1)} s, the slowest ${Math.max(...this.times).toFixed(1)} s${slow ? ` (${slow} took 2 s or more)` : ''}${this.second ? `, ${this.second} of them at the second try` : ''}`);
    }
    if (this.failed) {
      parts.push(`not done: ${this.failed}`);
    }
    return `last 24 hours: ${parts.join('; ')}.`;
  }
}

/** 7s, 3m 41s, 9h 42m. */
export function span(ms) {
  const s = Math.round(ms / 1000);
  if (s < 60) {
    return `${s}s`;
  }
  if (s < 3600) {
    return `${Math.floor(s / 60)}m ${s % 60}s`;
  }
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}
