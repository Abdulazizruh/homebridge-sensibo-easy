/**
 * How the temperature dial moves, in °C: the remote's own step, or whole degrees where the owner chose them over
 * the remote's half degrees. Never finer than the remote: a half degree it cannot set would only be refused or
 * rounded. A Fahrenheit remote keeps half a degree Celsius, about one degree Fahrenheit: a whole degree Celsius
 * would jump about two degrees Fahrenheit and skip settings the remote has.
 * One rule for HomeKit and Matter.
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
