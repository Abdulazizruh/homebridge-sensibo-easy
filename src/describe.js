/**
 * Turns what the account says about one device (a "pod") into what this plugin shows:
 * its kind, and the list of parts the owner may tick, each offered only when the device reports it.
 */

const MODEL_LABELS = {
  skyv1: 'Sensibo Sky', skyv2: 'Sensibo Sky', sky: 'Sensibo Sky',
  skyplus: 'Sensibo Air', air: 'Sensibo Air',
  airq: 'Sensibo Air Pro', airpro: 'Sensibo Air Pro',
  pure: 'Sensibo Pure',
  elements: 'Sensibo Elements',
};

/** Fan levels in the order of a slider, slowest first. "auto" is not a step: it is speed 0. */
const FAN_ORDER = ['quiet', 'low', 'medium_low', 'medium', 'medium_high', 'high', 'strong'];
const HK_MODES = ['cool', 'heat', 'auto'];
/** The parts that work with no Sensibo cloud at all: which modes the tile offers. */
export const LOCAL_PARTS = ['heat', 'auto'];

export function modelLabel(pod) {
  if (pod?.homekitOnly) {
    return pod.modelText ? `${pod.modelText} (HomeKit)` : 'Sensibo (HomeKit)';
  }
  return MODEL_LABELS[String(pod?.productModel ?? '').toLowerCase()] ?? `Sensibo (${pod?.productModel ?? 'unknown'})`;
}

export function kindOf(pod) {
  const model = String(pod?.productModel ?? '').toLowerCase();
  if (model === 'pure') {
    return 'purifier';
  }
  const modes = Object.keys(pod?.remoteCapabilities?.modes ?? {});
  if (model === 'elements' || modes.length === 0) {
    return 'monitor';
  }
  return 'ac';
}

const has = (v) => v !== undefined && v !== null;
const moving = (list) => (list ?? []).filter((v) => v !== 'stopped' && v !== 'fixedMiddle' && !/^fixed/i.test(v));

/** Everything the modes of the device offer, put together. */
export function capabilities(pod) {
  const modes = pod?.remoteCapabilities?.modes ?? {};
  const all = (key) => [...new Set(Object.values(modes).flatMap((m) => m?.[key] ?? []))];
  const fanLevels = all('fanLevels');
  const steps = FAN_ORDER.filter((l) => fanLevels.includes(l));
  // A level this list does not know keeps its place at the end, so no speed is lost.
  steps.push(...fanLevels.filter((l) => l !== 'auto' && !steps.includes(l)));
  const temps = {};
  const byMode = {};
  for (const [mode, m] of Object.entries(modes)) {
    const c = m?.temperatures?.C?.values;
    const f = m?.temperatures?.F?.values;
    const values = c?.length ? c : (f ?? []).map((v) => Math.round(((v - 32) * 5) / 9 * 2) / 2);
    if (values.length) {
      // The remote's own step: a whole degree on most, half a degree on some, whatever the list holds.
      const sorted = [...new Set(values)].sort((a, b) => a - b);
      const gaps = sorted.slice(1).map((v, i) => Math.round((v - sorted[i]) * 10) / 10).filter((g) => g > 0);
      const step = c?.length ? (gaps.length ? Math.min(...gaps) : 1) : 0.5;
      temps[mode] = { min: Math.min(...values), max: Math.max(...values), unit: c?.length ? 'C' : 'F', step };
    }
    const levels = m?.fanLevels ?? [];
    byMode[mode] = {
      temps: temps[mode] ?? null,
      // In the order the Sensibo app lists them, Auto last.
      fan: [...FAN_ORDER.filter((l) => levels.includes(l)), ...levels.filter((l) => l !== 'auto' && !FAN_ORDER.includes(l)), ...(levels.includes('auto') ? ['auto'] : [])],
      swing: m?.swing ?? [],
      swingH: m?.horizontalSwing ?? [],
      light: m?.light ?? [],
    };
  }
  return {
    modes: Object.keys(modes),
    fanSteps: steps,
    fanAuto: fanLevels.includes('auto'),
    swing: all('swing'),
    swingH: all('horizontalSwing'),
    light: all('light'),
    temps,
    byMode,
    // A remote whose power button toggles: what is shown can drift from the unit, so Sync earns its place.
    toggle: pod?.remote?.toggle === true || pod?.remoteCapabilities?.toggle === true,
  };
}

/**
 * @returns {{id:string, kind:'ac'|'purifier'|'monitor', model:string, name:string, room:string|null,
 *   caps:object, parts:{key:string, default:boolean, trial?:boolean}[], sensors:{id:string, main:boolean}[]}}
 */
/**
 * The device's name as the Sensibo app shows it: the room's name followed by what the device is
 * ("Living Door" becomes "Living Door AC", and a Pure and an Elements in one room stay apart).
 */
function deviceName(pod, kind) {
  const room = String(pod?.room?.name ?? '').trim();
  if (!room) {
    return modelLabel(pod);
  }
  const what = kind === 'ac' ? 'AC' : kind === 'purifier' ? 'Pure' : /element/i.test(String(pod?.productModel ?? '')) ? 'Elements' : '';
  return !what || new RegExp(`(^|\\s)${what}$`, 'i').test(room) ? room : `${room} ${what}`;
}

export function describePod(pod) {
  const kind = kindOf(pod);
  const caps = capabilities(pod);
  const m = pod?.measurements ?? {};
  const parts = [];
  const add = (key, on, def = true, trial = false) => {
    if (on) {
      parts.push({ key, default: def, ...(trial ? { trial: true } : {}) });
    }
  };
  const airQuality = has(m.tvoc) || has(m.pm25) || has(m.airQuality) || has(m.iaq);
  if (kind === 'ac') {
    // Heat is offered only where it is ticked; Auto can be left out too. Cool is always there.
    add('heat', caps.modes.includes('heat') && caps.modes.includes('cool'), false);
    add('auto', caps.modes.includes('auto') && caps.modes.includes('cool'));
    add('fan', caps.fanSteps.length > 0);
    add('swing', moving(caps.swing).length > 0);
    add('swingH', moving(caps.swingH).length > 0, false);
    add('dry', caps.modes.includes('dry'));
    add('fanMode', caps.modes.includes('fan'));
    add('light', caps.light.length > 1);
    add('humidity', has(m.humidity));
    add('filter', has(pod?.filtersCleaning));
    add('filterReset', has(pod?.filtersCleaning), false);
    add('climateReact', has(pod?.smartMode), false);
    add('airQuality', airQuality);
    add('co2', has(m.co2));
    add('feelsLike', has(m.feelsLike), false);
    add('motion', (pod?.motionSensors ?? []).length > 0);
    add('roomTemp', (pod?.motionSensors ?? []).some((x) => has(x?.measurements?.temperature)), false);
    add('occupancy', has(pod?.location?.occupancy), false);
    add('history', has(m.temperature), false);
    add('timer', true, false, true);
    add('sync', true, false, true);
  } else if (kind === 'purifier') {
    add('fan', caps.fanSteps.length > 0);
    add('pureBoost', true);
    add('light', caps.light.length > 1);
    add('airQuality', airQuality);
    add('filter', has(pod?.filtersCleaning));
    add('filterReset', has(pod?.filtersCleaning), false);
  } else {
    add('temperature', has(m.temperature));
    add('humidity', has(m.humidity));
    add('airQuality', airQuality);
    add('co2', has(m.co2));
    add('history', has(m.temperature), false);
  }
  if (pod?.homekitOnly) {
    // Linked by its HomeKit code alone: only what the device itself carries over HomeKit can be offered.
    parts.splice(0, parts.length, ...parts.filter((p) => LOCAL_PARTS.includes(p.key)));
  }
  return {
    id: String(pod.id),
    kind,
    homekitOnly: Boolean(pod?.homekitOnly),
    model: modelLabel(pod),
    name: deviceName(pod, kind),
    room: pod?.room?.name ?? null,
    caps: { ...caps, hkModes: HK_MODES.filter((x) => caps.modes.includes(x)) },
    parts,
    sensors: (pod?.motionSensors ?? []).map((s) => ({ id: String(s.id), main: Boolean(s.isMainSensor) })),
  };
}

/** Whether a part is shown: the owner's tick when there is one, the part's own default otherwise. */
/**
 * The name a device goes by. A name the owner typed wins. A saved name that is only the room's name is the
 * earlier default (the settings page used to save it), so the device's own name applies.
 */
export function nameFor(desc, entry) {
  return entry?.name && entry.name !== desc.room ? entry.name : desc.name;
}

export function partShown(desc, entry, key) {
  const part = desc.parts.find((p) => p.key === key);
  if (!part) {
    return false;
  }
  const tick = entry?.features?.[key];
  return typeof tick === 'boolean' ? tick : part.default;
}

/** Air quality on HomeKit's scale (1 excellent … 5 poor, 0 unknown), the worst of what is measured. */
/**
 * Sensibo's own limits, as the Sensibo app shows them for each reading (Good up to the first, Moderate up to
 * the second, High above). One table for every device and every place that judges the air.
 */
export const AQ_LIMITS = {
  iaq: { good: 100, moderate: 150 }, // Elements' own air quality score
  tvoc: { good: 500, moderate: 1500 }, // ppb
  pm25: { good: 25, moderate: 75 }, // µg/m³
  co2: { good: 1000, moderate: 2000 }, // ppm
  etoh: { good: 10, moderate: 20 }, // ppm (ethanol)
};

/** Sensibo's word for a reading, as Apple Home's level: Good 2, Moderate 3 (Fair), High 5 (Poor). */
export function aqBand(key, value) {
  const l = AQ_LIMITS[key];
  return value <= l.good ? 2 : value <= l.moderate ? 3 : 5;
}

/**
 * The air quality Apple Home shows: the same word the Sensibo app gives. Elements gives its own score (iaq),
 * which is taken as it is; otherwise the worst of the readings the device has, each judged by Sensibo's limits.
 */
export function airQualityLevel(pod) {
  const m = pod?.measurements ?? {};
  if (kindOf(pod) !== 'purifier' && has(m.iaq)) {
    return aqBand('iaq', m.iaq);
  }
  const levels = [];
  if (kindOf(pod) === 'purifier' && has(m.pm25)) {
    // Pure reports its own index: 1 good, 2 moderate, 3 bad.
    levels.push({ 1: 2, 2: 3, 3: 5 }[m.pm25] ?? 0);
  } else if (has(m.pm25)) {
    levels.push(aqBand('pm25', m.pm25));
  }
  for (const key of ['tvoc', 'co2', 'etoh']) {
    if (has(m[key])) {
      levels.push(aqBand(key, m[key]));
    }
  }
  return levels.length ? Math.max(...levels) : 0;
}
