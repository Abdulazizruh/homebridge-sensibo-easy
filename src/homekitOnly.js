import { readShape } from './localLink.js';

/**
 * A Sensibo device linked by its HomeKit setup code alone, with no Sensibo account. Everything the plugin
 * knows about it is read from the device itself over HomeKit, so it carries the basics only: power,
 * cooling/heating mode, target and room temperature (and humidity when the device reports it).
 */

const short = (type) => String(type).split('-')[0].replace(/^0+/, '').toUpperCase();

/** The id such a device goes by in this plugin: "HK" and its HomeKit id, with no colons. */
export function hkId(hapId) {
  return `HK${String(hapId).replace(/[^0-9a-z]/gi, '').toUpperCase()}`;
}

export function isHomeKitOnly(id) {
  return /^HK[0-9A-F]{12}$/.test(String(id));
}

/** What the device names itself in its accessory information (Model, Name). */
function information(db) {
  const out = {};
  for (const acc of db?.accessories ?? []) {
    for (const svc of acc.services ?? []) {
      if (short(svc.type) === '3E') {
        for (const c of svc.characteristics ?? []) {
          const key = { 21: 'model', 23: 'name', 20: 'maker' }[short(c.type)];
          if (key && typeof c.value === 'string' && c.value.trim()) {
            out[key] ??= c.value.trim();
          }
        }
      }
    }
  }
  return out;
}

function range(char, fallback) {
  const min = Number.isFinite(char?.min) ? char.min : fallback[0];
  const max = Number.isFinite(char?.max) ? char.max : fallback[1];
  const step = Number(char?.step) > 0 ? Math.max(0.5, Number(char.step)) : 1;
  const values = [];
  for (let v = min; v <= max + 1e-9 && values.length < 200; v += step) {
    values.push(Math.round(v * 2) / 2);
  }
  return values;
}

/**
 * Builds the device as the rest of the plugin knows devices ("a pod"), from what it says over HomeKit.
 * @param {object} db the accessory database the device sent
 * @param {{hapId: string, name?: string}} who
 */
export function podFromHomeKit(db, { hapId, name } = {}) {
  const info = readShape(db);
  if (!info) {
    return null;
  }
  const about = information(db);
  const c = info.chars;
  const room = String(name ?? '').trim() || about.name || String(hapId);
  const pod = {
    id: hkId(hapId),
    homekitOnly: true,
    hapId: String(hapId).toUpperCase(),
    room: { name: room },
    connectionStatus: { isAlive: true },
    measurements: {},
    modelText: about.model ?? null,
  };
  if (info.shape === 'purifier') {
    return { ...pod, productModel: 'pure', acState: { on: false, mode: 'fan' }, remoteCapabilities: { modes: { fan: {} } } };
  }
  // The modes the device accepts over HomeKit (cool, heat, auto), from the values its mode control allows.
  const thermostat = info.shape === 'thermostat';
  const modeChar = thermostat ? c['33'] : c.B2;
  const names = thermostat ? { 1: 'heat', 2: 'cool', 3: 'auto' } : { 0: 'auto', 1: 'heat', 2: 'cool' };
  const allowed = Array.isArray(modeChar?.valid) && modeChar.valid.length ? modeChar.valid : Object.keys(names).map(Number);
  const modes = {};
  for (const v of allowed) {
    const mode = names[v];
    if (!mode) {
      continue;
    }
    const char = thermostat ? c['35'] : mode === 'heat' ? c['12'] ?? c['0D'] : c['0D'] ?? c['12'];
    modes[mode] = { temperatures: { C: { isNative: true, values: range(char, [16, 30]) } } };
  }
  if (!modes.cool) {
    modes.cool = { temperatures: { C: { isNative: true, values: range(thermostat ? c['35'] : c['0D'], [16, 30]) } } };
  }
  const values = modes.cool.temperatures.C.values;
  return {
    ...pod,
    productModel: 'homekit',
    acState: { on: false, mode: 'cool', targetTemperature: values[Math.floor(values.length / 2)], temperatureUnit: 'C' },
    remoteCapabilities: { modes },
  };
}
