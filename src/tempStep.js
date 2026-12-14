/**
 * How the temperature dial moves, in °C: the remote's own step, or whole degrees where the owner chose them over
 * the remote's half degrees. Never finer than the remote: a half degree it cannot set would only be refused or
 * rounded. A Fahrenheit remote keeps half a degree Celsius, about one degree Fahrenheit: a whole degree Celsius
 * would jump about two degrees Fahrenheit and skip settings the remote has.
 * HomeKit's dial follows this step itself; Matter has no step of its own (see matterStep).
 * @param {{unit?: string, step?: number}} range
 * @param {{tempStep?: number}} [entry]
 */
export function tempStep(range, entry) {
  if (range?.unit !== 'C') {
    return 0.5;
  }
  const own = range.step ?? 1;
  return Number(entry?.tempStep) === 1 && own < 1 ? 1 : own;
}

/** A temperature brought onto the dial's steps and within the remote's range. */
export function onStep(value, range, entry) {
  const step = tempStep(range, entry);
  const v = Math.round(Number(value) / step) * step;
  return Math.min(range.max, Math.max(range.min, Math.round(v * 100) / 100));
}

/**
 * The step over Matter. Matter's thermostat has no step: Apple Home moves its dial half a degree at a time whatever
 * the device says. Whole degrees by default, half a degree where the owner chose it and the remote takes it.
 * Never finer than the remote. A Fahrenheit remote keeps half a degree Celsius, as in HomeKit.
 * @param {{unit?: string, step?: number}} range
 * @param {{matterTempStep?: number}} [entry]
 */
export function matterStep(range, entry) {
  if (range?.unit !== 'C') {
    return 0.5;
  }
  const own = range.step ?? 1;
  const wanted = Number(entry?.matterTempStep) === 0.5 ? 0.5 : 1;
  return Math.max(own, wanted);
}

/**
 * A temperature from Matter brought onto the step, moving the way it was moved: a tap up from 24 to 24.5 goes to
 * 25 and a tap down to 23.5 goes to 23, so every tap moves the unit, where rounding would have sent 23.5 back to 24.
 * With nothing to compare (the unit off, say) the nearest step is taken. Within the remote's range.
 */
export function matterTemp(value, current, range, entry) {
  const step = matterStep(range, entry);
  const q = Number(value) / step;
  const now = Number(current);
  const n = !Number.isFinite(now) || Number(value) === now ? Math.round(q)
    : Number(value) > now ? Math.ceil(q - 1e-9) : Math.floor(q + 1e-9);
  return Math.min(range.max, Math.max(range.min, Math.round(n * step * 100) / 100));
}
