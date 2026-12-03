/**
 * Where each fan step sits on Apple Home's 0–100 % slider.
 *
 * Medium is the middle of the slider (50 %) and the strongest step is the top (100 %), as people expect:
 * the steps below Medium share the lower half evenly and the steps above it share the upper half. A unit
 * without Medium has its steps spread evenly over the whole slider. 0 % is Auto where the unit has it.
 *
 *   quiet low medium high               → 17 · 33 · 50 · 100
 *   low medium high                     → 25 · 50 · 100
 *   low medium_low medium medium_high high strong → 17 · 33 · 50 · 67 · 83 · 100
 *   low high                            → 50 · 100
 */
export function fanPoints(steps) {
  const mid = steps.indexOf('medium');
  if (mid < 0) {
    return steps.map((_, i) => Math.round(((i + 1) * 100) / steps.length));
  }
  const above = steps.length - 1 - mid;
  return steps.map((_, i) => (i <= mid
    ? Math.round(((i + 1) * 50) / (mid + 1))
    : Math.round(50 + ((i - mid) * 50) / above)));
}

/** The slider value that shows a step (0 for Auto or an unknown level). */
export function speedOf(steps, level) {
  const i = steps.indexOf(level);
  return i < 0 ? 0 : fanPoints(steps)[i];
}

/** The step nearest a slider value; a tie goes to the stronger step. 0 % is Auto where there is one. */
export function levelOf(steps, value, hasAuto) {
  if (value <= 0) {
    return hasAuto ? 'auto' : steps[0];
  }
  const points = fanPoints(steps);
  let best = 0;
  points.forEach((p, i) => {
    if (Math.abs(p - value) <= Math.abs(points[best] - value)) {
      best = i;
    }
  });
  return steps[best];
}
