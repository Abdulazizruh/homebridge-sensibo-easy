// What a Sensibo device is over Matter, part by part.
//
// The parts are the ones the device shows in HomeKit (the owner's ticks, with HomeKit's names), so the two sides
// always hold the same things. The state comes from the device's link, the one state both sides read, and a
// command goes to the same link with the same rules HomeKit uses: the remote's own modes, temperature range and
// step, and speeds in the Sensibo app's order. Only what Matter has a place for is shown; the rest stays in HomeKit.

import { airQualityLevel, partShown } from '../describe.js';
import { targetC } from '../deviceLink.js';
import { matterTemp } from '../tempStep.js';

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const hundredths = (v) => Math.round(Number(v) * 100);

/** Parts that stay in HomeKit: Matter has no place for them in these device types. */
const HOMEKIT_ONLY = new Set(['filter', 'history']);

/** Matter's modes for an air conditioner, and back. */
const SYSTEM = { off: 0, auto: 1, cool: 3, heat: 4, fan: 7, dry: 8 };
const MODE_OF = Object.fromEntries(Object.entries(SYSTEM).map(([k, v]) => [v, k]));

/**
 * Speeds over Matter: the Sensibo app's order on 1 to 100 in equal stops (0 is "off" there, so the first speed
 * cannot sit at 0 as it does on HomeKit's slider), and Auto as Matter's own Auto.
 */
export function matterSpeeds(steps) {
  const n = steps.length;
  return steps.map((level, i) => ({ level, percent: Math.round(((i + 1) * 100) / n) }));
}

/** The speed nearest to a percentage (a tie goes to the stronger one). */
export function levelAt(steps, percent) {
  const stops = matterSpeeds(steps);
  let best = stops[0];
  for (const s of stops) {
    if (Math.abs(s.percent - percent) <= Math.abs(best.percent - percent)) {
      best = s;
    }
  }
  return best?.level ?? null;
}

/** Matter's three-step fan modes (low, medium, high) from a percentage. */
const fanModeOf = (percent) => (percent <= 33 ? 1 : percent <= 66 ? 2 : 3);

/** Matter's list of fan modes for this many speeds, with or without Auto. */
function sequence(n, auto) {
  if (n <= 1) {
    return 5; // off, high
  }
  if (n === 2) {
    return auto ? 3 : 1; // off, low, high (auto)
  }
  return auto ? 2 : 0; // off, low, medium, high (auto)
}

/** HomeKit's air quality (1 excellent … 5 poor) on Matter's scale (1 good … 5 very poor), 0 unknown. */
const airLevel = (pod) => clamp(Math.round(Number(airQualityLevel(pod)) || 0), 0, 5);

/**
 * Builds the parts of one device for Matter.
 * @param {object} ctx { hap, matter, accessory, link, desc, entry }
 * @returns {{ key: string, service: object|null, name: string, type: object, signature: string,
 *   state: () => object, handlers: object, follow: object[] }[]}
 */
export function partsOf(ctx) {
  const { hap, matter, accessory, link, desc, entry } = ctx;
  const { Service: S, Characteristic: C } = hap;
  const T = matter.deviceTypes;
  const R = matter.deviceRequirements ?? {};
  const shown = (key) => partShown(desc, entry, key);
  const m = () => link.pod?.measurements ?? {};
  const services = accessory.services.filter((s) => s.subtype);
  const bySub = (sub) => services.find((s) => s.subtype === sub) ?? null;
  const nameOf = (svc, fallback) => {
    const v = svc?.testCharacteristic(C.ConfiguredName) ? svc.getCharacteristic(C.ConfiguredName).value : svc?.getCharacteristic(C.Name).value;
    return String(v || fallback).slice(0, 32);
  };
  // The same setter HomeKit uses for the simple parts (switches, the light, the swing), so a refusal is known here.
  const setAs = async (c, v) => {
    try {
      await (c.handleSetRequest ? c.handleSetRequest(v) : c.setValue(v));
    } catch {
      throw new Error(`${desc.name} did not take the command.`);
    }
  };
  const out = [];
  const used = new Set();
  const caps = desc.caps;

  // ---- the air conditioner: one Matter air conditioner with its modes, temperatures, speeds and humidity ----
  if (desc.kind === 'ac' && bySub('main')) {
    const main = bySub('main');
    used.add('main').add('fan').add('humidity');
    const offered = [
      caps.modes.includes('cool') && 'cool',
      shown('heat') && caps.temps.heat && 'heat',
      shown('auto') && 'auto',
      shown('fanMode') && 'fan',
      shown('dry') && 'dry',
    ].filter(Boolean);
    const coolRange = caps.temps.cool ?? caps.temps.auto ?? caps.temps.dry ?? null;
    const heatRange0 = offered.includes('heat') ? caps.temps.heat : null;
    const cool = Boolean(coolRange) || !heatRange0;
    const auto = offered.includes('auto') && Boolean(heatRange0) && cool;
    // With Auto, Matter asks that the heating limits stay at or below the cooling ones: held there, only then.
    const heatRange = auto && coolRange ? { ...heatRange0, max: Math.min(heatRange0.max, coolRange.max), min: Math.min(heatRange0.min, coolRange.min) } : heatRange0;
    const heat = Boolean(heatRange);
    const withFan = shown('fan') && caps.fanSteps.length > 0;
    const withHumidity = shown('humidity');
    const features = [heat && 'Heating', cool && 'Cooling', auto && 'AutoMode'].filter(Boolean);
    let type = T.RoomAirConditioner;
    const extra = [];
    if (R.RoomAirConditioner?.ThermostatServer) {
      extra.push(R.RoomAirConditioner.ThermostatServer.with(...features));
    }
    if (withFan && R.RoomAirConditioner?.FanControlServer) {
      extra.push(caps.fanAuto ? R.RoomAirConditioner.FanControlServer.with('Auto') : R.RoomAirConditioner.FanControlServer);
    }
    if (extra.length) {
      type = type.with(...extra);
    }
    const steps = caps.fanSteps;
    const stops = matterSpeeds(steps);
    const percentOf = (level) => stops.find((s) => s.level === level)?.percent ?? null;
    const lastManual = () => {
      const l = accessory.context?.lastManualFan;
      return percentOf(steps.includes(l) ? l : steps[Math.floor((steps.length - 1) / 2)]) ?? 50;
    };
    const state = () => {
      const ac = link.ac;
      const on = Boolean(ac.on);
      const mode = ac.mode;
      const t = targetC(ac);
      let systemMode = SYSTEM.off;
      if (on) {
        systemMode = mode === 'heat' && heat ? SYSTEM.heat : mode === 'auto' && auto ? SYSTEM.auto : mode === 'dry' ? SYSTEM.dry : mode === 'fan' ? SYSTEM.fan : cool ? SYSTEM.cool : SYSTEM.heat;
      }
      const thermostat = { systemMode, controlSequenceOfOperation: heat && cool ? 4 : heat ? 2 : 0 };
      const room = num(m().temperature);
      thermostat.externalMeasuredIndoorTemperature = room === null ? null : hundredths(room);
      if (cool) {
        Object.assign(thermostat, { occupiedCoolingSetpoint: hundredths(clamp(t ?? coolRange.min, coolRange.min, coolRange.max)), minCoolSetpointLimit: hundredths(coolRange.min), maxCoolSetpointLimit: hundredths(coolRange.max) });
      }
      if (heat) {
        Object.assign(thermostat, { occupiedHeatingSetpoint: hundredths(clamp(t ?? heatRange.min, heatRange.min, heatRange.max)), minHeatSetpointLimit: hundredths(heatRange.min), maxHeatSetpointLimit: hundredths(heatRange.max) });
      }
      if (auto) {
        // One set temperature: in Auto the two points are the same, with no gap between them.
        thermostat.minSetpointDeadBand = 0;
      }
      const clusters = { onOff: { onOff: on }, thermostat };
      if (withFan) {
        const isAuto = ac.fanLevel === 'auto';
        const p = isAuto ? lastManual() : percentOf(ac.fanLevel) ?? lastManual();
        clusters.fanControl = {
          fanModeSequence: sequence(steps.length, caps.fanAuto),
          fanMode: !on ? 0 : isAuto ? 5 : fanModeOf(p),
          // Off with the unit, so the mode and the percentage never disagree.
          percentSetting: !on ? 0 : isAuto ? null : p,
          percentCurrent: on ? p : 0,
        };
      }
      if (withHumidity) {
        const h = num(m().humidity);
        clusters.relativeHumidityMeasurement = { measuredValue: h === null ? null : clamp(hundredths(h), 0, 10000) };
      }
      return clusters;
    };
    // A setpoint from Matter, on the Matter step (whole degrees unless half chosen); a mode that takes no temperature gets none.
    const setTemp = async (value, range) => {
      const mode = link.ac.on ? link.ac.mode : null;
      if (mode && caps.byMode?.[mode] && !caps.byMode[mode].temps) {
        return null;
      }
      const t = matterTemp(Number(value) / 100, targetC(link.ac), range, entry);
      return t === targetC(link.ac) ? null : link.setAc({ targetTemperature: t, temperatureUnit: 'C' });
    };
    const handlers = {
      onOff: {
        on: () => (link.ac.on ? null : link.setAc({ on: true })),
        off: () => (link.ac.on ? link.setAc({ on: false }) : null),
      },
      thermostat: {
        systemModeChange: async ({ systemMode }) => {
          if (systemMode === SYSTEM.off) {
            return link.ac.on ? link.setAc({ on: false }) : null;
          }
          const mode = MODE_OF[systemMode];
          if (!mode || !offered.includes(mode)) {
            throw new Error('This air conditioner does not offer that mode here.');
          }
          if (['cool', 'heat', 'auto'].includes(mode)) {
            accessory.context.lastMode = mode; // as HomeKit's tile keeps it, so both switch on to the same mode
          }
          return link.ac.on && link.ac.mode === mode ? null : link.setAc({ on: true, mode });
        },
        ...(cool ? { occupiedCoolingSetpointChange: ({ occupiedCoolingSetpoint }) => setTemp(occupiedCoolingSetpoint, coolRange) } : {}),
        ...(heat ? { occupiedHeatingSetpointChange: ({ occupiedHeatingSetpoint }) => setTemp(occupiedHeatingSetpoint, heatRange) } : {}),
      },
    };
    if (withFan) {
      const speed = async (level) => (level && level !== link.ac.fanLevel ? link.setAc({ fanLevel: level }) : null);
      handlers.fanControl = {
        // The fan cannot stop while the unit runs: "off" here is left alone, and the slider comes back.
        percentSettingChange: ({ percentSetting }) => {
          if (percentSetting === null) {
            return caps.fanAuto ? speed('auto') : null;
          }
          return Number(percentSetting) > 0 ? speed(levelAt(steps, Number(percentSetting))) : null;
        },
        fanModeChange: ({ fanMode }) => {
          if (fanMode === 5 || fanMode === 6) {
            return caps.fanAuto ? speed('auto') : null;
          }
          const p = { 1: 33, 2: 66, 3: 100 }[fanMode];
          return p ? speed(levelAt(steps, p)) : null;
        },
      };
    }
    out.push({
      key: 'main', service: main, name: nameOf(main, desc.name), type,
      signature: JSON.stringify(['ac', features, offered, withFan, withHumidity, steps, caps.fanAuto]),
      state, handlers, follow: [],
    });
  }

  // The up-down swing sits on HomeKit's fan strip; over Matter it is a switch of its own, which every app shows.
  const strip = bySub('fan');
  if (desc.kind === 'ac' && strip?.testCharacteristic(C.SwingMode)) {
    const c = strip.getCharacteristic(C.SwingMode);
    const put = (v) => setAs(c, v);
    out.push({
      key: 'swing', service: strip, name: String(`${nameOf(bySub('main'), desc.name)} Swing`).slice(0, 32), type: T.OnOffOutlet, signature: 'switch',
      state: () => ({ onOff: { onOff: Number(c.value) === 1 } }),
      handlers: { onOff: { on: () => put(1), off: () => put(0) } },
      follow: [c],
    });
  }

  // ---- the purifier: a Matter fan (Homebridge has no Matter air purifier yet) ----
  if (desc.kind === 'purifier' && bySub('main')) {
    const main = bySub('main');
    used.add('main');
    const steps = shown('fan') ? caps.fanSteps : [];
    const stops = matterSpeeds(steps);
    const percentOf = (level) => stops.find((s) => s.level === level)?.percent ?? null;
    const auto = steps.length > 0 && caps.fanAuto;
    const state = () => {
      const ac = link.ac;
      const on = Boolean(ac.on);
      if (!steps.length) {
        return { fanControl: { fanModeSequence: 5, fanMode: on ? 3 : 0, percentSetting: on ? 100 : 0, percentCurrent: on ? 100 : 0 } };
      }
      const isAuto = ac.fanLevel === 'auto';
      const p = percentOf(ac.fanLevel) ?? 100;
      return {
        fanControl: {
          fanModeSequence: sequence(steps.length, auto),
          fanMode: !on ? 0 : isAuto ? 5 : fanModeOf(p),
          percentSetting: !on ? 0 : isAuto ? null : p,
          percentCurrent: on && !isAuto ? p : 0,
        },
      };
    };
    const set = async (level) => {
      const ac = link.ac;
      if (level === null) {
        return ac.on ? link.setAc({ on: false }) : null;
      }
      const patch = {};
      if (!ac.on) {
        patch.on = true;
      }
      if (level !== true && level !== ac.fanLevel) {
        patch.fanLevel = level;
      }
      return Object.keys(patch).length ? link.setAc(patch) : null;
    };
    out.push({
      key: 'main', service: main, name: nameOf(main, desc.name), type: T.Fan,
      signature: JSON.stringify(['purifier', steps, auto]),
      state,
      handlers: {
        fanControl: {
          percentSettingChange: ({ percentSetting }) => {
            if (percentSetting === null) {
              return auto ? set('auto') : set(true);
            }
            const p = Number(percentSetting);
            return p <= 0 ? set(null) : set(steps.length ? levelAt(steps, p) : true);
          },
          fanModeChange: ({ fanMode }) => {
            if (fanMode === 0) {
              return set(null);
            }
            if (fanMode === 5 || fanMode === 6) {
              return auto ? set('auto') : set(true);
            }
            const p = { 1: 33, 2: 66, 3: 100 }[fanMode];
            return set(p && steps.length ? levelAt(steps, p) : true);
          },
        },
      },
      follow: [],
    });
  }

  // ---- the air: one air quality sensor with each reading the device has, and for Elements its temperature too ----
  const airSvc = bySub('airQuality') ?? bySub('co2');
  if (airSvc) {
    used.add('airQuality').add('co2');
    const monitor = desc.kind === 'monitor';
    const has = (k) => num(m()[k]) !== null;
    const withCo2 = shown('co2') && has('co2');
    const withPm = shown('airQuality') && desc.kind !== 'purifier' && has('pm25');
    const withVoc = shown('airQuality') && has('tvoc');
    const withTemp = monitor && shown('temperature') && has('temperature');
    const withHum = monitor && shown('humidity') && has('humidity');
    if (withTemp) {
      used.add('temperature');
    }
    if (withHum) {
      used.add('humidity');
    }
    const state = () => {
      const v = m();
      const out2 = { airQuality: { airQuality: airLevel(link.pod) } };
      if (withCo2) {
        out2.carbonDioxideConcentrationMeasurement = { measuredValue: num(v.co2), measurementUnit: 0 }; // ppm
      }
      if (withPm) {
        out2.pm25ConcentrationMeasurement = { measuredValue: num(v.pm25), measurementUnit: 4 }; // µg/m³
      }
      if (withVoc) {
        out2.totalVolatileOrganicCompoundsConcentrationMeasurement = { measuredValue: num(v.tvoc), measurementUnit: 1 }; // ppb, as Sensibo reports it
      }
      if (withTemp) {
        out2.temperatureMeasurement = { measuredValue: num(v.temperature) === null ? null : hundredths(v.temperature) };
      }
      if (withHum) {
        out2.relativeHumidityMeasurement = { measuredValue: num(v.humidity) === null ? null : clamp(hundredths(v.humidity), 0, 10000) };
      }
      return out2;
    };
    // Elements is one air sensor; on an air conditioner or a purifier it is the air part.
    out.push({
      key: monitor ? 'air' : airSvc.subtype, service: airSvc, name: nameOf(monitor ? (bySub('temperature') ?? airSvc) : airSvc, desc.name), type: T.AirQualitySensor,
      signature: JSON.stringify(['air', withCo2, withPm, withVoc, withTemp, withHum]),
      state, handlers: {}, follow: [],
    });
  }

  // ---- everything else the device shows, each as HomeKit has it ----
  for (const svc of services) {
    const key = svc.subtype;
    if (used.has(key) || HOMEKIT_ONLY.has(key)) {
      continue;
    }
    const name = nameOf(svc, desc.name);
    const value = (type, fallback) => (svc.testCharacteristic(type) ? svc.getCharacteristic(type).value ?? fallback : fallback);
    const put = (type, v) => setAs(svc.getCharacteristic(type), v);
    if (svc.UUID === S.Switch.UUID) {
      out.push({
        key, service: svc, name, type: T.OnOffOutlet, signature: 'switch',
        state: () => ({ onOff: { onOff: Boolean(value(C.On, false)) } }),
        handlers: { onOff: { on: () => put(C.On, true), off: () => put(C.On, false) } },
        follow: [svc.getCharacteristic(C.On)],
      });
    } else if (svc.UUID === S.Lightbulb.UUID) {
      const dim = svc.testCharacteristic(C.Brightness);
      out.push({
        key, service: svc, name, type: dim ? T.DimmableLight : T.OnOffLight, signature: `light:${dim}`,
        state: () => ({
          onOff: { onOff: Boolean(value(C.On, false)) },
          ...(dim ? { levelControl: { currentLevel: clamp(Math.round((Number(value(C.Brightness, 100)) / 100) * 254), 1, 254), minLevel: 1, maxLevel: 254 } } : {}),
        }),
        handlers: {
          onOff: { on: () => put(C.On, true), off: () => put(C.On, false) },
          ...(dim ? {
            levelControl: {
              moveToLevel: ({ level } = {}) => put(C.Brightness, clamp(Math.round((Number(level) / 254) * 100), 1, 100)),
              moveToLevelWithOnOff: async ({ level } = {}) => {
                await put(C.Brightness, clamp(Math.round((Number(level) / 254) * 100), 1, 100));
                if (!value(C.On, false)) {
                  await put(C.On, true);
                }
              },
            },
          } : {}),
        },
        follow: [svc.getCharacteristic(C.On), ...(dim ? [svc.getCharacteristic(C.Brightness)] : [])],
      });
    } else if (svc.UUID === S.TemperatureSensor.UUID) {
      out.push({
        key, service: svc, name, type: T.TemperatureSensor, signature: 'temp',
        state: () => ({ temperatureMeasurement: { measuredValue: hundredths(value(C.CurrentTemperature, 0)) } }),
        handlers: {}, follow: [svc.getCharacteristic(C.CurrentTemperature)],
      });
    } else if (svc.UUID === S.HumiditySensor.UUID) {
      out.push({
        key, service: svc, name, type: T.HumiditySensor, signature: 'hum',
        state: () => ({ relativeHumidityMeasurement: { measuredValue: clamp(hundredths(value(C.CurrentRelativeHumidity, 0)), 0, 10000) } }),
        handlers: {}, follow: [svc.getCharacteristic(C.CurrentRelativeHumidity)],
      });
    } else if (svc.UUID === S.MotionSensor.UUID) {
      out.push({
        key, service: svc, name, type: T.MotionSensor, signature: 'motion',
        state: () => ({ occupancySensing: { occupancy: { occupied: Boolean(value(C.MotionDetected, false)) } } }),
        handlers: {}, follow: [svc.getCharacteristic(C.MotionDetected)],
      });
    } else if (svc.UUID === S.OccupancySensor.UUID) {
      out.push({
        key, service: svc, name, type: T.MotionSensor, signature: 'occupancy',
        state: () => ({ occupancySensing: { occupancy: { occupied: Number(value(C.OccupancyDetected, 0)) === 1 } } }),
        handlers: {}, follow: [svc.getCharacteristic(C.OccupancyDetected)],
      });
    }
  }
  return out;
}
