/**
 * Where each fan step sits on Apple Home's 0–100 % slider, and the slider's own stops.
 *
 * Medium is the middle of the slider (50 %) and the strongest step is the top (100 %), as people expect.
 * The slider moves in equal stops (as in the Samsung plugin), so the numbers between two steps never show:
 * the stop is the half slider over the number of steps on its busier side. A stop that carries no step of
 * its own (above Medium on a unit with fewer steps there) belongs to the next step up, so any move up from
 * Medium is the next speed, and the slider settles on it. A unit without Medium has its steps spread evenly
 * over the whole slider. 0 % is Auto where the unit has it.
 *
 *   quiet low medium high               → 16.7 · 33.3 · 50 · 100      (stops of 16.7: 66.7 and 83.3 are High)
 *   low medium high                     → 25 · 50 · 100               (stops of 25: 75 is High)
 *   low medium_low medium medium_high high strong → 16.7 · 33.3 · 50 · 66.7 · 83.3 · 100
 *   low high                            → 50 · 100
 */

/** The size of one stop on the slider. */
export function fanStop(steps) {
  const mid = steps.indexOf('medium');
  if (mid < 0) {
    return 100 / Math.max(steps.length, 1);
  }
  return 50 / Math.max(mid + 1, steps.length - 1 - mid, 1);
}

export function fanPoints(steps) {
  const mid = steps.indexOf('medium');
  const stop = fanStop(steps);
  if (mid < 0) {
    return steps.map((_, i) => (i + 1) * stop);
  }
  const half = Math.round(50 / stop); // stops in each half
  const above = steps.length - 1 - mid;
  return steps.map((_, i) => (i <= mid
    ? Math.round(((i + 1) * half) / (mid + 1)) * stop
    : (half + Math.round(((i - mid) * half) / above)) * stop));
}

/** The slider value that shows a step (0 for Auto or an unknown level). */
export function speedOf(steps, level) {
  const i = steps.indexOf(level);
  return i < 0 ? 0 : fanPoints(steps)[i];
}

/**
 * The step a slider value means: the first step at or above it, so a stop between two steps is the stronger
 * one. 0 % is Auto where there is one.
 */
export function levelOf(steps, value, hasAuto) {
  if (value <= 0) {
    return hasAuto ? 'auto' : steps[0];
  }
  const points = fanPoints(steps);
  const i = points.findIndex((p) => p >= value - 0.5);
  return steps[i < 0 ? steps.length - 1 : i];
}
