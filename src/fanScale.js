/**
 * Where each fan speed sits on Apple Home's 0–100 % slider: in the order the Sensibo app lists them, spread
 * evenly from 0 to 100, with Auto last (100 %) where the unit has it. The slider moves in equal stops (as in
 * the Samsung plugin), one stop per speed, so it jumps from speed to speed and only their numbers show.
 *
 *   quiet low medium high + auto        → 0 · 25 · 50 · 75 · 100 (Auto)   — Medium in the middle
 *   low medium high + auto              → 0 · 33 · 67 · 100 (Auto)
 *   low medium high                     → 0 · 50 · 100
 */

/** The speeds in slider order: the unit's own steps, then Auto where it has it. */
export function fanOrder(steps, hasAuto) {
  return hasAuto ? [...steps, 'auto'] : [...steps];
}

/** The size of one stop on the slider. */
export function fanStop(steps, hasAuto) {
  const n = fanOrder(steps, hasAuto).length;
  return n > 1 ? 100 / (n - 1) : 100;
}

export function fanPoints(steps, hasAuto) {
  const order = fanOrder(steps, hasAuto);
  return order.length > 1 ? order.map((_, i) => i * fanStop(steps, hasAuto)) : [100];
}

/** The slider value that shows a speed (the first stop for an unknown one). */
export function speedOf(steps, level, hasAuto) {
  const i = fanOrder(steps, hasAuto).indexOf(level);
  return fanPoints(steps, hasAuto)[i < 0 ? 0 : i];
}

/** The speed a slider value means: the nearest stop, a tie going to the stronger one. */
export function levelOf(steps, value, hasAuto) {
  const order = fanOrder(steps, hasAuto);
  const points = fanPoints(steps, hasAuto);
  let best = 0;
  points.forEach((p, i) => {
    if (Math.abs(p - value) <= Math.abs(points[best] - value)) {
      best = i;
    }
  });
  return order[best];
}
