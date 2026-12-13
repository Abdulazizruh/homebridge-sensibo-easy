/**
 * Host control: an optional interface for desktop apps that run Homebridge and this plugin inside themselves,
 * such as Easy Bridge.
 *
 * - It works only when such an app has put globalThis.easyBridge in the process before the plugin loads. In
 *   Homebridge itself there is no such object, and nothing here runs: no provider, no listener, no log line.
 * - It opens no connection of its own, to the device or to Sensibo, and writes no file. Values are read from
 *   what the plugin already holds; commands go the way a command from the Home app goes (gathered into one,
 *   the second try, the link already open), and a part only Sensibo's cloud carries is refused while the cloud
 *   cannot reach the device.
 * - It changes nothing in HomeKit, in Matter or in the settings, has no setting of its own, and writes nothing
 *   to the plugin's log.
 *
 * The app calls list(), set(id, key, value) and, if it likes, onChange(callback) on the provider registered as
 * globalThis.easyBridge.register('homebridge-sensibo-easy', provider).
 */
import { airQualityLevel, describePod, partShown } from './describe.js';
import { targetC } from './deviceLink.js';
import { PLUGIN_NAME } from './settings.js';
import { onStep, tempStep } from './tempStep.js';

const has = (v) => v !== undefined && v !== null && !(typeof v === 'number' && !Number.isFinite(v));
const LOCAL_MODES = ['cool', 'heat', 'auto'];

const MODE_LABELS = { cool: 'Cool', heat: 'Heat', auto: 'Auto', dry: 'Dry', fan: 'Fan Only' };
const FAN_LABELS = { quiet: 'Quiet', low: 'Low', medium_low: 'Medium Low', medium: 'Medium', medium_high: 'Medium High', high: 'High', strong: 'Strong', auto: 'Auto' };
const SWING_LABELS = { stopped: 'Stopped', rangeFull: 'Full Range' };
const LIGHT_LABELS = { on: 'On', off: 'Off', dim: 'Dim' };
const AQ_WORDS = { 2: 'Good', 3: 'Moderate', 5: 'High' };
/** Readings Sensibo reports, with the unit it reports them in. */
const READINGS = [
  ['iaq', 'Air Quality Index', ''],
  ['tvoc', 'VOC', 'ppb'],
  ['pm25', 'PM2.5', 'µg/m³'],
  ['co2', 'CO2', 'ppm'],
  ['etoh', 'Ethanol', 'ppm'],
];

/** "fixedMiddleTop" → "Fixed Middle Top". */
function words(value, known = {}) {
  const v = String(value);
  return known[v] ?? v.replace(/_/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/\b\w/g, (c) => c.toUpperCase());
}

const options = (list, labels) => list.map((value) => ({ value, label: words(value, labels) }));

/**
 * The properties of one device, each with how to read it and how to change it. Built from what the plugin holds;
 * a property the device does not have is not in the list.
 */
function propertiesOf(platform, d) {
  const { link } = d;
  const pod = link.pod;
  const desc = describePod(pod);
  const entry = (platform.config.devices ?? []).find((e) => String(e?.id) === String(link.id)) ?? {};
  const local = link.mode === 'local';
  const shown = (key) => partShown(desc, entry, key) && !(local && desc.kind === 'purifier' && key === 'fan');
  const has_ = (key) => desc.parts.some((p) => p.key === key);
  const m = () => link.pod?.measurements ?? {};
  const ac = () => link.ac;
  const list = [];
  /** @param {object} f the property as the app sees it, with scope, get and set kept beside it */
  const add = (f) => list.push(f);
  const run = (call, after) => link.run(call, after);

  if (desc.kind === 'ac' || desc.kind === 'purifier') {
    add({ key: 'on', label: 'Power', type: 'bool', group: 'main', inHome: true, scope: 'basic',
      get: () => Boolean(ac().on), set: (v) => link.setAc({ on: v }) });
  }

  if (desc.kind === 'ac') {
    const caps = desc.caps;
    const byMode = caps.byMode ?? {};
    const all = Object.values(caps.temps);
    const range = () => byMode[ac().mode]?.temps ?? (all.length
      ? { min: Math.min(...all.map((r) => r.min)), max: Math.max(...all.map((r) => r.max)), unit: all[0].unit, step: Math.min(...all.map((r) => r.step ?? 1)) }
      : { min: 16, max: 30, unit: 'C', step: 1 });
    const r = range();
    add({ key: 'targetTemperature', label: 'Target Temperature', type: 'number', group: 'main', inHome: true, scope: 'basic',
      min: r.min, max: r.max, step: tempStep(r, entry), unit: '°C',
      get: () => targetC(ac()),
      set: (v) => {
        // As from the Home app: a mode whose remote takes no temperature (Auto on many, the Fan mode on all) gets none.
        const mode = ac().on ? ac().mode : null;
        if (mode && byMode[mode] && !byMode[mode].temps) {
          throw new Error(`${words(mode, MODE_LABELS)} takes no temperature on this remote`);
        }
        return link.setAc({ targetTemperature: onStep(v, range(), entry), temperatureUnit: 'C' });
      } });

    // Over the home network alone, only the modes HomeKit carries: Cool, Heat and Auto.
    const modes = desc.homekitOnly || local ? caps.modes.filter((x) => LOCAL_MODES.includes(x)) : caps.modes;
    if (modes.length > 1) {
      add({ key: 'mode', label: 'Mode', type: 'enum', group: 'mode', inHome: true,
        scope: (v) => (v === undefined || LOCAL_MODES.includes(v) ? 'basic' : 'cloud'),
        options: options(modes, MODE_LABELS), get: () => ac().mode ?? null,
        set: (v) => {
          if (caps.hkModes.includes(v)) {
            d.accessory.context.lastMode = v; // the Home tile switches back on in this mode, as after a change there
          }
          return link.setAc({ mode: v });
        } });
    }
  }

  if (!desc.homekitOnly) {
    if (desc.kind === 'ac' || desc.kind === 'purifier') {
      // The choices of the mode the device is in now: what it would refuse is not offered.
      const now = desc.caps.byMode?.[ac().mode];
      const fan = now?.fan?.length ? now.fan : [...desc.caps.fanSteps, ...(desc.caps.fanAuto ? ['auto'] : [])];
      if (has_('fan') && fan.length) {
        add({ key: 'fanLevel', label: 'Fan', type: 'enum', group: 'fan', inHome: shown('fan'), options: options(fan, FAN_LABELS),
          get: () => ac().fanLevel ?? null, set: (v) => link.setAc({ fanLevel: v }) });
      }
      if (desc.kind === 'ac') {
        for (const [key, part, label, all] of [['swing', 'swing', 'Swing', desc.caps.swing], ['horizontalSwing', 'swingH', 'Swing L-R', desc.caps.swingH]]) {
          const listed = now ? (key === 'swing' ? now.swing : now.swingH) : all;
          if (has_(part) && listed?.length > 1) {
            add({ key, label, type: 'enum', group: 'swing', inHome: shown(part), options: options(listed, SWING_LABELS),
              get: () => ac()[key] ?? null, set: (v) => link.setAc({ [key]: v }) });
          }
        }
      }
      const light = now?.light?.length ? now.light : desc.caps.light;
      if (has_('light') && light.length > 1) {
        add({ key: 'light', label: desc.kind === 'purifier' ? 'Light' : 'Light Display', type: 'enum', group: 'feature', inHome: shown('light'),
          options: options(light, LIGHT_LABELS), get: () => ac().light ?? null, set: (v) => link.setAc({ light: v }) });
      }
    }
    if (has_('climateReact')) {
      add({ key: 'climateReact', label: 'Climate React', type: 'bool', group: 'feature', inHome: shown('climateReact'),
        get: () => Boolean(link.pod?.smartMode?.enabled),
        set: (on) => run((c) => c.setClimateReact(desc.id, on), (p) => ({ ...p, smartMode: { ...p.smartMode, enabled: on } })) });
    }
    if (has_('timer')) {
      // As the Timer tile in the Home app: on sets Sensibo's timer to turn the unit the other way after the owner's minutes.
      const minutes = Math.min(1440, Math.max(1, Number(entry.timerMinutes) || 60));
      add({ key: 'timer', label: 'Timer', type: 'bool', group: 'feature', inHome: shown('timer'),
        get: () => Boolean(link.pod?.timer?.isEnabled),
        set: (on) => run((c) => (on ? c.setTimer(desc.id, minutes, { ...ac(), on: !ac().on }) : c.clearTimer(desc.id)),
          (p) => ({ ...p, timer: on ? { isEnabled: true } : null })) });
    }
    if (has_('pureBoost')) {
      add({ key: 'pureBoost', label: 'Pure Boost', type: 'bool', group: 'feature', inHome: shown('pureBoost'),
        get: () => Boolean(link.pod?.pureBoostConfig?.enabled),
        set: (on) => run((c) => c.setPureBoost(desc.id, on), (p) => ({ ...p, pureBoostConfig: { ...p.pureBoostConfig, enabled: on } })) });
    }
  }

  // Readings, as the Home app shows them: the device's own figures, the last ones the plugin holds.
  const reading = (key, label, unit, inHome, get, scope = 'cloud') => add({ key, label, type: 'reading', group: 'reading', readOnly: true, inHome, unit, scope, get });
  if (has(m().temperature)) {
    reading('temperature', 'Temperature', '°C', desc.kind === 'ac' || shown('temperature'), () => m().temperature, 'basic');
  }
  if (has(m().humidity)) {
    reading('humidity', 'Humidity', '%', shown('humidity'), () => m().humidity, () => (link.local?.state?.humidity !== undefined ? 'basic' : 'cloud'));
  }
  if (!desc.homekitOnly) {
    if (has(m().feelsLike)) {
      reading('feelsLike', 'Feels Like', '°C', shown('feelsLike'), () => m().feelsLike);
    }
    if (has_('filter')) {
      reading('filter', 'Filter', '%', shown('filter'), () => {
        const f = link.pod?.filtersCleaning ?? {};
        const total = Number(f.filtersCleanSecondsThreshold);
        const used = Number(f.acOnSecondsSinceLastFiltersClean);
        return total > 0 && Number.isFinite(used) ? Math.min(100, Math.max(0, Math.round(100 - (used / total) * 100))) : null;
      });
    }
    if (desc.kind !== 'purifier') {
      // A Pure's PM2.5 is its own index (1 good, 2 moderate, 3 bad), not a density: it is read through the word below.
      for (const [key, label, unit] of READINGS) {
        if (has(m()[key])) {
          reading(key, label, unit, key === 'co2' ? shown('co2') : ['tvoc', 'pm25'].includes(key) && shown('airQuality'), () => m()[key]);
        }
      }
    }
    if (airQualityLevel(pod)) {
      // The word the Sensibo app gives: the worst of the readings, each by Sensibo's own limits (AQ_LIMITS).
      reading('airQuality', 'Air Quality', '', shown('airQuality'), () => AQ_WORDS[airQualityLevel(link.pod)] ?? null);
    }
  }
  return { desc, list };
}

const scopeOf = (f, value) => (typeof f.scope === 'function' ? f.scope(value) : f.scope ?? 'cloud');

/** The property as the app sees it, without the plugin's own parts. */
function shownToApp(f, link) {
  const scope = scopeOf(f);
  const out = { key: f.key, label: f.label, type: f.type, value: link.ok(scope) ? (f.get() ?? null) : null, inHome: Boolean(f.inHome) };
  for (const k of ['options', 'min', 'max', 'step', 'unit', 'group']) {
    if (f[k] !== undefined && f[k] !== '') {
      out[k] = f[k];
    }
  }
  // A part only Sensibo's cloud carries cannot be changed while the plugin reaches the device on the home network alone.
  if (f.readOnly || (f.type !== 'reading' && link.mode === 'local' && scope === 'cloud')) {
    out.readOnly = true;
  }
  return out;
}

/** The value the app sent, as this property takes it, or an error the app can show. */
function checked(f, value) {
  if (f.type === 'reading' || f.readOnly) {
    throw new Error(`${f.label} is a reading and cannot be set`);
  }
  if (f.type === 'bool') {
    if (typeof value !== 'boolean') {
      throw new Error(`${f.label} takes true or false`);
    }
    return value;
  }
  if (f.type === 'enum') {
    if (!f.options.some((o) => o.value === value)) {
      throw new Error(`${f.label} takes one of: ${f.options.map((o) => o.value).join(', ')}`);
    }
    return value;
  }
  const n = Number(value);
  if (typeof value === 'boolean' || value === null || value === '' || !Number.isFinite(n)) {
    throw new Error(`${f.label} takes a number`);
  }
  if (n < f.min || n > f.max) {
    throw new Error(`${f.label} takes ${f.min} to ${f.max}${f.unit ?? ''}`);
  }
  return n;
}

/** What the plugin offers the app: list, set and onChange, as agreed with Easy Bridge. */
export function makeProvider(platform) {
  const listeners = new Set();
  const watched = new WeakSet();

  const watch = (id, link) => {
    if (!link || watched.has(link)) {
      return;
    }
    watched.add(link);
    link.on('change', () => {
      for (const callback of listeners) {
        try {
          callback(String(id));
        } catch {
          // The app's own trouble never reaches the device.
        }
      }
    });
  };
  const watchAll = () => platform.devices.forEach((d, id) => watch(id, d.link));

  const device = (id) => {
    const d = platform.devices.get(String(id));
    if (!d?.link?.pod) {
      throw new Error(`No device ${id} is shown by this plugin now`);
    }
    return d;
  };

  return {
    async list() {
      watchAll();
      const out = [];
      for (const [id, d] of platform.devices) {
        if (!d.link?.pod) {
          continue; // not read from the account yet
        }
        const { list } = propertiesOf(platform, d);
        out.push({ id, name: d.link.name ?? id, uuid: d.accessory.UUID, features: list.map((f) => shownToApp(f, d.link)) });
      }
      return out;
    },

    async set(id, key, value) {
      const d = device(id);
      watch(String(id), d.link);
      const { link } = d;
      const f = propertiesOf(platform, d).list.find((x) => x.key === key);
      if (!f) {
        throw new Error(`${link.name ?? id} has no ${key}`);
      }
      const v = checked(f, value);
      const scope = scopeOf(f, v);
      if (link.mode === 'local' && scope === 'cloud') {
        throw new Error(`${f.label} needs Sensibo's cloud, and the plugin reaches ${link.name ?? id} on the home network alone`);
      }
      if (!link.ok(scope)) {
        // The same refusal as a press in the Home app.
        throw new Error(scope === 'basic'
          ? `${link.name ?? id} answers neither on the home network nor through Sensibo's cloud right now`
          : `${f.label} needs Sensibo's cloud, which cannot reach ${link.name ?? id} right now`);
      }
      const now = f.get();
      if (now === v || (f.type === 'number' && Number(now) === v)) {
        return now; // already so: nothing is sent, as from the Home app
      }
      try {
        await f.set(v);
      } catch (err) {
        // Told to the app, which asked; the plugin's log says nothing about the app.
        throw new Error(`${f.label} was not changed: ${err.message}`);
      }
      return f.get() ?? null;
    },

    onChange(callback) {
      if (typeof callback !== 'function') {
        return () => {};
      }
      listeners.add(callback);
      watchAll();
      return () => listeners.delete(callback);
    },
  };
}

/**
 * Offers the plugin's devices to Easy Bridge when the plugin runs inside it. In Homebridge there is no
 * globalThis.easyBridge, and nothing is done: no provider, no listener, no line in the log.
 */
export function offerToEasyBridge(platform) {
  // Nothing here may throw into Homebridge's start: whatever the app put in globalThis is read inside the try.
  // Nothing is written to the plugin's log either, whatever happens: an app that cannot take the devices is
  // the app's own matter, and Homebridge goes on as if it were not there.
  try {
    const host = globalThis.easyBridge;
    if (!host || typeof host.register !== 'function') {
      return null;
    }
    const provider = makeProvider(platform);
    host.register(PLUGIN_NAME, provider);
    return provider;
  } catch {
    return null;
  }
}
