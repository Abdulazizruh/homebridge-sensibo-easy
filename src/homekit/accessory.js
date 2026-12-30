import { airQualityLevel, nameFor, partShown } from '../describe.js';
import { targetC } from '../deviceLink.js';
import { fanStop, levelOf, speedOf } from '../fanScale.js';
import { History } from '../history.js';
import { tempStep } from '../tempStep.js';

const LABELS = {
  fan: 'Fan', dry: 'Dry', fanMode: 'Fan Only', swingH: 'Swing L-R', light: 'Light Display', humidity: 'Humidity',
  filter: 'Filter', climateReact: 'Climate React', airQuality: 'Air Quality', co2: 'CO2', motion: 'Motion',
  occupancy: 'Occupancy', feelsLike: 'Feels Like', roomTemp: 'Room Temp', timer: 'Timer', sync: 'Sync', filterReset: 'Filter Cleaned', pureBoost: 'Pure Boost', temperature: 'Temperature',
};
const MOVING = (list) => (list ?? []).filter((v) => v !== 'stopped' && !/^fixed/i.test(v));
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/**
 * One Sensibo device as one HomeKit accessory. Built from the parts the owner ticked; calling
 * build() again after a change of options adds and removes services without a restart.
 */
/** An "inactive" this soon after a 0 % speed is part of that drag (seen up to a few seconds late). */
const DRAG_MS = 3000;
/** How long a change waits to see whether Apple Home sends its companion (a 0 % with an off, say). */
const WAIT_MS = 300;
/** A speed this soon after a switch-on came with it from Apple Home. */
const SWITCH_ON_MS = 1500;
/** How long after the last slider write the sliders are put on the real step. */
const SNAP_MS = 1500;

/** How long the Home app waits for a command's answer; one still on its way then is answered as accepted. */
export const ANSWER_MS = 2000;

export class SensiboAccessory {
  /** @param {{api: any, log: any, accessory: any, link: import('../deviceLink.js').DeviceLink, refreshSoon: Function}} deps */
  constructor(deps) {
    Object.assign(this, deps);
    this.hap = this.api.hap;
    this.binds = [];
    this.link.on('change', () => this.refresh());
  }

  /** @param {object} desc from describePod @param {object} entry the device's settings @param {{look?: string}} options */
  build(desc, entry, options = {}) {
    const { Service, Characteristic: C } = this.hap;
    this.last = { desc, entry, options }; // to make the parts anew as they are (mainFirst)
    if (this.renumbering && !options.anew) {
      return null; // the other parts are out for a moment (mainFirst): they come back with these settings
    }
    this.desc = desc;
    this.entry = entry;
    this.binds = [];
    this.wanted = new Set();
    // The tiles the owner sees: the information service and Eve's history store are no tiles.
    const tiles = () => new Map(this.accessory.services.filter((s) => s.UUID !== Service.AccessoryInformation.UUID && !/^E863F007/i.test(s.UUID))
      .map((s) => [`${s.UUID}/${s.subtype ?? ''}`, s.getCharacteristic(C.Name).value ?? s.displayName]));
    const before = tiles();
    const name = nameFor(desc, entry);
    const was = this.accessory.context.name;
    this.renamed = this.accessory.context.name !== name;
    if (this.renamed && this.accessory.context.name !== undefined) {
      this.accessory.updateDisplayName?.(name);
    }
    this.accessory.context.name = name;
    this.name = name;
    this.told = [];
    this.accessory.getService(Service.AccessoryInformation)
      .setCharacteristic(C.Manufacturer, 'Sensibo')
      .setCharacteristic(C.Model, desc.model)
      .setCharacteristic(C.SerialNumber, desc.id)
      .setCharacteristic(C.FirmwareRevision, cleanVersion(this.link.pod?.firmwareVersion));
    const shown = (key) => partShown(desc, entry, key);

    if (desc.kind === 'ac') {
      // Only the modes ticked for this device are offered on its tile. The tile still counts every mode the unit can
      // run in (mainModes): a unit heating with Heat not ticked shows as on, and "off" stops it. Dry and Fan Only are
      // left to their own switches where those are shown, and counted by the main tile where they are not.
      const offered = desc.caps.hkModes.filter((m) => m === 'cool' || !desc.parts.some((p) => p.key === m) || shown(m));
      const unswitched = [['dry', 'dry'], ['fan', 'fanMode']].filter(([m, part]) => desc.caps.modes.includes(m) && !shown(part)).map(([m]) => m);
      this.desc = { ...desc, caps: { ...desc.caps, hkModes: offered.length ? offered : desc.caps.hkModes, mainModes: [...desc.caps.hkModes, ...unswitched] } };
      const main = options.look === 'thermostat' ? this.#thermostat(shown) : this.#heaterCooler(shown);
      main.setPrimaryService(true);
      for (const mode of ['dry', 'fanMode']) {
        if (shown(mode)) {
          const real = mode === 'dry' ? 'dry' : 'fan';
          this.#switch(mode, () => Boolean(this.link.ac.on) && this.link.ac.mode === real,
            (on) => (on ? this.link.setAc({ on: true, mode: real }) : this.link.ac.mode === real ? this.link.setAc({ on: false }) : null));
        }
      }
      if (shown('swingH')) {
        const list = desc.caps.swingH;
        this.#switch('swingH', () => Boolean(this.link.ac.on) && MOVING(list).includes(this.link.ac.horizontalSwing),
          (on) => this.link.setAc(on ? { on: true, horizontalSwing: preferred(list) } : { horizontalSwing: list.includes('stopped') ? 'stopped' : list[0] }));
      }
      if (shown('climateReact')) {
        this.#switch('climateReact', () => Boolean(this.link.pod?.smartMode?.enabled),
          (on) => this.link.run((c) => c.setClimateReact(desc.id, on), (pod) => ({ ...pod, smartMode: { ...pod.smartMode, enabled: on } })));
      }
      if (shown('timer')) {
        const minutes = clamp(Number(entry.timerMinutes) || 60, 1, 1440);
        this.#switch('timer', () => Boolean(this.link.pod?.timer?.isEnabled),
          (on) => this.link.run((c) => (on ? c.setTimer(desc.id, minutes, { ...this.link.ac, on: !this.link.ac.on }) : c.clearTimer(desc.id)),
            (pod) => ({ ...pod, timer: on ? { isEnabled: true } : null })));
      }
      if (shown('sync')) {
        // A press, not a state: it tells Sensibo the AC is really the other way round, and springs back.
        const s = this.#switch('sync', () => false, async (on) => {
          if (on) {
            const to = !this.link.ac.on;
            await this.link.run((c) => c.assumePower(desc.id, this.link.ac, to), (pod) => ({ ...pod, acState: { ...pod.acState, on: to } }));
            setTimeout(() => s.updateCharacteristic(C.On, false), 1000).unref?.();
          }
        });
      }
      if (shown('motion')) {
        desc.sensors.forEach((sensor, i) => {
          const svc = this.#service(Service.MotionSensor, `motion-${sensor.id}`, i ? `Motion ${i + 1}` : 'Motion');
          const read = () => (this.link.pod?.motionSensors ?? []).find((x) => String(x.id) === sensor.id);
          this.#bind(svc, C.MotionDetected, () => Boolean(read()?.measurements?.motion));
          this.#bind(svc, C.StatusActive, () => read()?.connectionStatus?.isAlive !== false);
        });
      }
      if (shown('feelsLike')) {
        const svc = this.#service(Service.TemperatureSensor, 'feelsLike', LABELS.feelsLike);
        this.#bind(svc, C.CurrentTemperature, () => this.#measure('feelsLike', 0));
      }
      if (shown('roomTemp')) {
        desc.sensors.forEach((sensor, i) => {
          const svc = this.#service(Service.TemperatureSensor, `roomTemp-${sensor.id}`, i ? `${LABELS.roomTemp} ${i + 1}` : LABELS.roomTemp);
          const read = () => Number((this.link.pod?.motionSensors ?? []).find((x) => String(x.id) === sensor.id)?.measurements?.temperature);
          this.#bind(svc, C.CurrentTemperature, () => (Number.isFinite(read()) ? read() : 0));
        });
      }
      if (shown('occupancy')) {
        const svc = this.#service(Service.OccupancySensor, 'occupancy', LABELS.occupancy);
        this.#bind(svc, C.OccupancyDetected, () => (['none', 'away'].includes(String(this.link.pod?.location?.occupancy ?? 'none')) ? 0 : 1));
      }
    } else if (desc.kind === 'purifier') {
      this.#purifier(shown).setPrimaryService(true);
    } else if (shown('temperature')) {
      const svc = this.#service(Service.TemperatureSensor, 'temperature', '');
      this.#bind(svc, C.CurrentTemperature, () => this.#measure('temperature', 0), null, 'basic');
      svc.setPrimaryService(true);
    }

    if (shown('light') && desc.kind === 'purifier') {
      // A purifier's light is its own lamp: a bulb on the same tile, on or off whatever the fan does.
      const { caps } = desc;
      const bulb = this.#service(Service.Lightbulb, 'light', 'Light');
      const on = caps.light.includes('on') ? 'on' : caps.light.find((v) => v !== 'off');
      this.#bind(bulb, C.On, () => (this.link.ac.light ?? 'off') !== 'off',
        (v) => (v ? ((this.link.ac.light ?? 'off') !== 'off' ? null : this.link.setAc({ light: on })) : this.link.setAc({ light: 'off' })));
      if (caps.light.includes('dim')) {
        this.#bind(bulb, C.Brightness, () => (this.link.ac.light === 'dim' ? 50 : this.link.ac.light === 'off' ? 0 : 100),
          (v) => (v <= 0 ? null : this.link.setAc({ light: v <= 50 ? 'dim' : on })));
      }
    } else if (shown('light')) {
      this.#switch('light', () => Boolean(this.link.ac.on) && this.link.ac.light !== 'off',
        (on) => this.link.setAc({ light: on ? (desc.caps.light.includes('on') ? 'on' : desc.caps.light.find((v) => v !== 'off')) : 'off' }));
    }
    // As in the Samsung plugin, an air conditioner carries its humidity and its filter inside its own tile, and a
    // purifier its filter. They follow the tile's own reach, so a slow cloud never turns the whole tile to
    // No Response: between readings they keep the last figure.
    const main = [...this.wanted].find((s) => s.subtype === 'main');
    const inTile = (key) => Boolean(main) && shown(key) && (desc.kind === 'ac' || (key === 'filter' && desc.kind === 'purifier'));
    const drop = (svc, chars) => chars.forEach((c) => svc?.testCharacteristic(c) && svc.removeCharacteristic(svc.getCharacteristic(c)));
    if (main && !inTile('humidity') && main.UUID !== Service.AirPurifier.UUID) {
      drop(main, [C.CurrentRelativeHumidity]);
    }
    if (main && !inTile('filter') && main.UUID !== Service.AirPurifier.UUID) {
      drop(main, [C.FilterChangeIndication, C.FilterLifeLevel, C.ResetFilterIndication]);
    }
    if (inTile('humidity')) {
      this.#bind(main, C.CurrentRelativeHumidity, () => clamp(Math.round(this.#measure('humidity', 0)), 0, 100), null, 'basic');
    } else if (shown('humidity')) {
      const svc = this.#service(Service.HumiditySensor, 'humidity', LABELS.humidity);
      this.#bind(svc, C.CurrentRelativeHumidity, () => clamp(Math.round(this.#measure('humidity', 0)), 0, 100), null,
        () => (this.link.local?.state?.humidity !== undefined ? 'basic' : 'cloud'));
    }
    if (shown('airQuality')) {
      const svc = this.#service(Service.AirQualitySensor, 'airQuality', LABELS.airQuality);
      const m = () => this.link.pod?.measurements ?? {};
      this.#bind(svc, C.AirQuality, () => airQualityLevel(this.link.pod));
      if (m().tvoc !== undefined && m().tvoc !== null) {
        // Sensibo reports parts per billion; HomeKit wants µg/m³.
        // Shown as it is: Apple's own limit (1,000 µg/m³) would stop a high reading there.
        svc.getCharacteristic(C.VOCDensity).setProps({ maxValue: 20000 });
        this.#bind(svc, C.VOCDensity, () => clamp(Math.round(m().tvoc * 4.57), 0, 20000));
      }
      if (desc.kind !== 'purifier' && m().pm25 !== undefined && m().pm25 !== null) {
        this.#bind(svc, C.PM2_5Density, () => clamp(Math.round(m().pm25), 0, 1000));
      }
    }
    if (shown('co2')) {
      const limit = Number(entry.co2Alert) || 1500;
      const svc = this.#service(Service.CarbonDioxideSensor, 'co2', LABELS.co2);
      this.#bind(svc, C.CarbonDioxideLevel, () => clamp(Math.round(this.#measure('co2', 0)), 0, 100000));
      this.#bind(svc, C.CarbonDioxideDetected, () => (this.#measure('co2', 0) > limit ? 1 : 0));
    }
    if (shown('filterReset')) {
      // The Home app shows the filter's state but offers no way to reset it: this press says "the filter was cleaned".
      const r = this.#switch('filterReset', () => false, async (on) => {
        if (on) {
          await this.link.run((c) => c.resetFilter(desc.id), (pod) => ({ ...pod, filtersCleaning: { ...pod.filtersCleaning, shouldCleanFilters: false, acOnSecondsSinceLastFiltersClean: 0 } }));
          setTimeout(() => r.updateCharacteristic(C.On, false), 1000).unref?.();
        }
      });
    }
    if (shown('filter')) {
      // Inside the main tile when there is one; a tile of its own otherwise.
      const svc = inTile('filter') ? main : this.#service(Service.FilterMaintenance, 'filter', LABELS.filter);
      const scope = svc === main ? 'basic' : 'cloud';
      const f = () => this.link.pod?.filtersCleaning ?? {};
      this.#bind(svc, C.FilterChangeIndication, () => (f().shouldCleanFilters ? 1 : 0), null, scope);
      this.#bind(svc, C.FilterLifeLevel, () => {
        const total = Number(f().filtersCleanSecondsThreshold);
        const used = Number(f().acOnSecondsSinceLastFiltersClean);
        return total > 0 && Number.isFinite(used) ? clamp(Math.round(100 - (used / total) * 100), 0, 100) : 100;
      }, null, scope);
      this.#bind(svc, C.ResetFilterIndication, null,
        () => this.link.run((c) => c.resetFilter(desc.id), (pod) => ({ ...pod, filtersCleaning: { ...pod.filtersCleaning, shouldCleanFilters: false, acOnSecondsSinceLastFiltersClean: 0 } })), scope);
    }

    if (shown('history') && this.historyDir) {
      // The Eve app draws temperature and humidity over time from this.
      try {
        this.history ??= new History({ api: this.api, accessory: this.accessory, log: this.log, dir: this.historyDir, id: desc.id, withCo2: this.link.pod?.measurements?.co2 !== undefined });
        this.wanted.add(this.history.service);
      } catch (err) {
        this.log.warn(`${this.name}: history could not start (${err.message}).`);
      }
    } else {
      this.history = null;
    }

    for (const svc of [...this.accessory.services]) {
      if (svc.UUID !== Service.AccessoryInformation.UUID && !this.wanted.has(svc)) {
        this.accessory.removeService(svc);
      }
    }
    // The main part: the one the Home app is meant to draw the device by. Kept first in order; what the Home
    // app goes by, though, is the part's number, which the bridge gives once and keeps (drawnBy).
    this.main = [...this.wanted].find((svc) => svc.isPrimaryService) ?? null;
    const list = this.accessory.services;
    const at = list.indexOf(this.main);
    const first = list.findIndex((svc) => svc.UUID !== Service.AccessoryInformation.UUID);
    if (at > first && first >= 0) {
      list.splice(at, 1);
      list.splice(first, 0, this.main);
    }
    this.refresh();
    this.#tell(this.told);
    const after = tiles();
    // Labels without the device's name in front, as the settings page shows them.
    const bare = (n) => String(n ?? '').replace(`${this.name} `, '').replace(`${was} `, '');
    return {
      added: [...after].filter(([k]) => !before.has(k)).map(([, n]) => bare(n)),
      removed: [...before].filter(([k]) => !after.has(k)).map(([, n]) => bare(n)),
      renamed: before.size > 0 && this.renamed ? name : null,
    };
  }

  /**
   * The part the Home app draws this device by when it is not the main one, or null. The Home app was seen to
   * take the part with the lowest number, not the one marked primary; the bridge gives a part its number when
   * it is first made and keeps it. A main part made after the others (the look of an air conditioner changed,
   * a monitor's temperature turned off and on again) is numbered after them, so the device shows as a fan, a
   * switch or another sensor. Known only once the bridge has numbered the parts.
   */
  get drawnBy() {
    const { Service } = this.hap;
    const main = this.main;
    if (!main?.iid) {
      return null;
    }
    const lower = this.accessory.services.filter((s) => s !== main && s.UUID !== Service.AccessoryInformation.UUID && !/^E863F007/i.test(s.UUID) && s.iid && s.iid < main.iid);
    return lower.sort((a, b) => a.iid - b.iid)[0] ?? null;
  }

  /** What that part looks like in the Home app: 'fan', 'switch', 'light' or 'sensor'; null when the device is drawn by its main part. */
  get drawnAs() {
    const { Service } = this.hap;
    const by = this.drawnBy;
    return !by ? null : by.UUID === Service.Fanv2.UUID ? 'fan' : by.UUID === Service.Switch.UUID ? 'switch' : by.UUID === Service.Lightbulb.UUID ? 'light' : 'sensor';
  }

  /**
   * Puts that right, as turning every other part off and on again would: the other parts are taken out, the
   * bridge forgets their numbers (it does so a second after a change), and they are made again with new
   * numbers, all after the main part's. The Home app then has the same parts as new ones: a name typed there
   * for one of them, and an automation or scene using one, are gone. The main part, with the device's room,
   * name and automations, is not touched. Eve's history part is made again too; its readings are in a file.
   * @returns {Promise<string[]>} the names of the parts made anew
   */
  async mainFirst(waitMs = 2500) {
    const { Service } = this.hap;
    const main = this.main;
    if (!main || !this.last || this.renumbering || !this.drawnBy) {
      return [];
    }
    this.renumbering = true;
    try {
      const others = this.accessory.services.filter((s) => s !== main && s.UUID !== Service.AccessoryInformation.UUID);
      const names = others.filter((s) => !/^E863F007/i.test(s.UUID)).map((s) => s.displayName);
      others.forEach((s) => this.accessory.removeService(s));
      this.history = null;
      await new Promise((resolve) => { setTimeout(resolve, waitMs); });
      if (this.last) {
        this.build(this.last.desc, this.last.entry, { ...this.last.options, anew: true });
      }
      return names;
    } finally {
      this.renumbering = false;
    }
  }

  /**
   * A new name reaches the Home app only as an event: Apple Home keeps the names it was given and
   * re-reads them neither on a restart nor on a reconnect. After a restart the hubs are not listening
   * yet, so the new names are announced again a few times while they come back.
   */
  #tell(list) {
    (this.tellTimers ?? []).forEach(clearTimeout);
    this.tellTimers = [];
    if (!list.length) {
      return;
    }
    const { Characteristic: C } = this.hap;
    for (const ms of [15_000, 60_000, 180_000]) {
      const t = setTimeout(() => list.forEach(([svc, name]) => {
        const c = svc.getCharacteristic(C.ConfiguredName);
        if (c.value === name) {
          c.sendEventNotification?.(name);
        }
      }), ms);
      t.unref?.();
      this.tellTimers.push(t);
    }
  }

  // ---- the main tiles ----

  #heaterCooler(shown) {
    const { Service, Characteristic: C } = this.hap;
    const { caps } = this.desc;
    const svc = this.#service(Service.HeaterCooler, 'main', '');
    const hk = caps.hkModes;
    const active = () => this.#running();
    this.#bind(svc, C.Active, () => (active() ? 1 : 0), async (v) => {
      // As in the Samsung plugin: Apple Home sends "inactive" when the speed slider reaches 0 %, before or a
      // few seconds after the speed. That drag means Auto and the unit stays on; any other "inactive" is off.
      // So an "inactive" for a unit that runs waits a moment to see whether a 0 % speed comes with it.
      if (!v && active()) {
        await new Promise((r) => setTimeout(r, WAIT_MS));
      }
      if (!v && Date.now() - (this.zeroAt ?? 0) < DRAG_MS) {
        this.zeroAt = 0;
        this.#snap();
        return null;
      }
      if (v && !active()) {
        this.switchOnAt = Date.now();
      }
      return this.#power(Boolean(v));
    }, 'basic');
    this.#bind(svc, C.CurrentHeaterCoolerState, () => {
      if (!active()) {
        return 0;
      }
      const mode = this.link.ac.mode;
      const warmer = this.#measure('temperature', 0) > (targetC(this.link.ac) ?? 0);
      return mode === 'cool' || mode === 'dry' ? 3 : mode === 'heat' ? 2 : mode === 'fan' ? 1 : warmer ? 3 : 2;
    }, null, 'basic');
    const targets = { auto: 0, heat: 1, cool: 2 };
    svc.getCharacteristic(C.TargetHeaterCoolerState).setProps({ validValues: hk.map((m) => targets[m]).sort() });
    this.#bind(svc, C.TargetHeaterCoolerState, () => targets[hk.includes(this.link.ac.mode) ? this.link.ac.mode : this.#lastMode()] ?? targets[hk[0]],
      (v) => this.#mode(Object.keys(targets).find((k) => targets[k] === v)), 'basic');
    this.#bind(svc, C.CurrentTemperature, () => this.#measure('temperature', 0), null, 'basic');
    for (const [mode, char] of [['cool', C.CoolingThresholdTemperature], ['heat', C.HeatingThresholdTemperature]]) {
      const range = caps.temps[mode] ?? (mode === 'cool' ? caps.temps.auto : null);
      if (range) {
        svc.getCharacteristic(char).setProps({ minValue: range.min, maxValue: range.max, minStep: this.#tempStep(range) });
        this.#bind(svc, char, () => clamp(targetC(this.link.ac) ?? range.min, range.min, range.max), (v) => this.#setTemp(v), 'basic');
      }
    }
    this.#bind(svc, C.TemperatureDisplayUnits, () => (this.link.ac.temperatureUnit === 'F' ? 1 : 0), () => null, 'basic');
    this.#fanOn(svc, shown, false);
    if (shown('swing')) {
      this.#fanStrip(shown);
    }
    return svc;
  }

  /**
   * The fan strip: speed and the up-down swing. The swing is here and never on the main tile,
   * so a tap on the air conditioner or thermostat tile cannot move the vanes.
   */
  #fanStrip(shown) {
    const { Service, Characteristic: C } = this.hap;
    const fan = this.#service(Service.Fanv2, 'fan', LABELS.fan);
    // As in the Samsung plugin: the strip switches the AC on, never off (Apple Home sends "inactive" when its
    // slider reaches 0 %, which is the first speed, Quiet).
    this.#bind(fan, C.Active, () => (this.link.ac.on ? 1 : 0), (v) => {
      if (v && !this.link.ac.on) {
        this.switchOnAt = Date.now();
        return this.#power(true);
      }
      this.#snap();
      return null;
    }, 'basic');
    this.#fanOn(fan, shown, true);
    return fan;
  }

  #thermostat(shown) {
    const { Service, Characteristic: C } = this.hap;
    const { caps } = this.desc;
    const svc = this.#service(Service.Thermostat, 'main', '');
    const hk = caps.hkModes;
    const states = { heat: 1, cool: 2, auto: 3 };
    const active = () => this.#running();
    this.#bind(svc, C.CurrentHeatingCoolingState, () => {
      if (!active()) {
        return 0;
      }
      const mode = this.link.ac.mode;
      return mode === 'heat' ? 1 : mode === 'cool' || mode === 'dry' ? 2 : mode === 'fan' ? 0 : this.#measure('temperature', 0) > (targetC(this.link.ac) ?? 0) ? 2 : 1;
    }, null, 'basic');
    svc.getCharacteristic(C.TargetHeatingCoolingState).setProps({ validValues: [0, ...hk.map((m) => states[m])].sort() });
    // A mode that is not ticked has no value here: the tile shows the mode it would switch on to.
    this.#bind(svc, C.TargetHeatingCoolingState, () => (active() ? states[hk.includes(this.link.ac.mode) ? this.link.ac.mode : this.#lastMode()] : 0),
      (v) => {
        if (v === 0) {
          return this.#power(false);
        }
        // Choosing a mode on a thermostat is also how it is switched on: power and mode go together.
        const mode = Object.keys(states).find((k) => states[k] === v);
        this.accessory.context.lastMode = mode;
        return active() && mode === this.link.ac.mode ? null : this.link.setAc({ on: true, mode });
      }, 'basic');
    this.#bind(svc, C.CurrentTemperature, () => this.#measure('temperature', 0), null, 'basic');
    const all = Object.values(caps.temps);
    const range = all.length
      ? { min: Math.min(...all.map((r) => r.min)), max: Math.max(...all.map((r) => r.max)), unit: all[0].unit, step: Math.min(...all.map((r) => r.step ?? 1)) }
      : { min: 16, max: 30, unit: 'C', step: 1 };
    svc.getCharacteristic(C.TargetTemperature).setProps({ minValue: range.min, maxValue: range.max, minStep: this.#tempStep(range) });
    this.#bind(svc, C.TargetTemperature, () => clamp(targetC(this.link.ac) ?? range.min, range.min, range.max), (v) => this.#setTemp(v), 'basic');
    this.#bind(svc, C.TemperatureDisplayUnits, () => (this.link.ac.temperatureUnit === 'F' ? 1 : 0), () => null, 'basic');
    if (shown('fan') || shown('swing')) {
      this.#fanStrip(shown);
    }
    return svc;
  }

  #purifier(shown) {
    const { Service, Characteristic: C } = this.hap;
    const svc = this.#service(Service.AirPurifier, 'main', '');
    this.#bind(svc, C.Active, () => (this.link.ac.on ? 1 : 0), (v) => (Boolean(v) === Boolean(this.link.ac.on) ? null : this.link.setAc({ on: Boolean(v) })), 'basic');
    this.#bind(svc, C.CurrentAirPurifierState, () => (this.link.ac.on ? 2 : 0), null, 'basic');
    const boost = () => Boolean(this.link.pod?.pureBoostConfig?.enabled);
    this.#bind(svc, C.TargetAirPurifierState, () => (boost() ? 1 : 0), (v) => {
      const on = v === 1;
      if (!shown('pureBoost') || on === boost()) {
        return null;
      }
      return this.link.run((c) => c.setPureBoost(this.desc.id, on), (pod) => ({ ...pod, pureBoostConfig: { ...pod.pureBoostConfig, enabled: on } }));
    });
    this.#fanOn(svc, shown, false);
    return svc;
  }

  /** Fan speed (0 is Auto where the device has it) on the given service, and the up-down swing when asked. */
  #fanOn(svc, shown, withSwing) {
    const { Characteristic: C } = this.hap;
    const { caps } = this.desc;
    const steps = caps.fanSteps;
    if (shown('fan') && steps.length) {
      const toSpeed = (level) => speedOf(steps, level, caps.fanAuto);
      // The speeds in the Sensibo app's order, Quiet at 0 and Auto at 100, in equal stops as in the Samsung
      // plugin: the slider jumps from speed to speed and shows only those numbers.
      svc.getCharacteristic(C.RotationSpeed).setProps({ minValue: 0, maxValue: 100, minStep: fanStop(steps, caps.fanAuto) });
      this.#bind(svc, C.RotationSpeed, () => toSpeed(this.link.ac.fanLevel), async (v) => {
        this.speedAt = Date.now();
        if (v <= 0) {
          this.zeroAt = Date.now();
        }
        // Switching on from a tile, Apple Home sends a speed of its own with it (often 100 %). That is no choice
        // of the user's: the unit comes back with its own speed. The two arrive in either order, so a speed
        // for a unit that is off waits a moment to see whether it came with a switch-on.
        if (!this.link.ac.on) {
          await new Promise((r) => setTimeout(r, WAIT_MS));
        }
        if (Date.now() - (this.switchOnAt ?? 0) < SWITCH_ON_MS) {
          // Only the one speed that came with it: a move of the slider right after is the user's.
          this.switchOnAt = 0;
          this.#snap();
          return null;
        }
        // The nearest speed: the first at 0 %, Auto at 100 % where the unit has it.
        const level = levelOf(steps, v, caps.fanAuto);
        // The slider settles on the step really chosen, once the finger has let go, on every tile at once.
        this.#snap();
        return level === this.link.ac.fanLevel ? null : this.link.setAc({ fanLevel: level });
      });
    } else if (svc.testCharacteristic(C.RotationSpeed)) {
      svc.removeCharacteristic(svc.getCharacteristic(C.RotationSpeed));
    }
    // Auto and Manual above the slider on the fan strip, as in the Samsung plugin: Auto is the device's own
    // automatic fan, and Manual goes back to the last speed chosen by hand.
    if (withSwing && shown('fan') && steps.length && caps.fanAuto) {
      this.#bind(svc, C.TargetFanState, () => {
        const level = this.link.ac.fanLevel;
        if (steps.includes(level)) {
          this.accessory.context.lastManualFan = level;
        }
        return level === 'auto' ? 1 : 0;
      }, async (v) => {
        if (v === 1) {
          this.autoAt = Date.now();
          return this.link.ac.fanLevel === 'auto' ? null : this.link.setAc({ fanLevel: 'auto' });
        }
        // Apple Home sends Manual along with a slider move, before or after the speed: the speed on the
        // slider is the one wanted, not the last manual speed. So Manual waits a moment to see.
        await new Promise((r) => setTimeout(r, WAIT_MS));
        const slid = Date.now() - (this.speedAt ?? 0) < DRAG_MS && (this.speedAt ?? 0) > (this.autoAt ?? 0);
        if (this.link.ac.fanLevel !== 'auto' || slid) {
          return null;
        }
        const back = [this.accessory.context.lastManualFan, 'medium', 'low', 'high', steps[0]].find((x) => x && steps.includes(x));
        return this.link.setAc({ fanLevel: back });
      });
    } else if (svc.testCharacteristic(C.TargetFanState)) {
      svc.removeCharacteristic(svc.getCharacteristic(C.TargetFanState));
    }
    if (withSwing && shown('swing')) {
      const list = caps.swing;
      // What "on" and "off" mean is the owner's choice from this remote's own positions (full range, a fixed
      // top, a fixed middle …); by default the widest movement and "stopped".
      const onValue = list.includes(this.entry?.swingOn) ? this.entry.swingOn : preferred(list);
      const offValue = list.includes(this.entry?.swingOff) && this.entry.swingOff !== onValue ? this.entry.swingOff : (list.includes('stopped') ? 'stopped' : list[0]);
      // Like left-right: starting the swing while the AC is off switches it on.
      this.#bind(svc, C.SwingMode, () => {
        const now = this.link.ac.swing;
        return now === onValue || (now !== offValue && MOVING(list).includes(now)) ? 1 : 0;
      }, (v) => this.link.setAc(v ? { on: true, swing: onValue } : { swing: offValue }));
    } else if (svc.testCharacteristic(C.SwingMode)) {
      svc.removeCharacteristic(svc.getCharacteristic(C.SwingMode));
    }
  }

  // ---- helpers ----

  #lastMode() {
    const hk = this.desc.caps.hkModes;
    const last = this.accessory.context.lastMode;
    return hk.includes(last) ? last : hk.includes('cool') ? 'cool' : hk[0];
  }

  /** Every tile shows the device as it is, once the finger has let go of a slider. */
  #snap() {
    clearTimeout(this.snapTimer);
    this.snapTimer = setTimeout(() => this.refresh(), SNAP_MS);
    this.snapTimer.unref?.();
  }

  /** Switching on from the tile resumes the last cooling or heating mode, in one command. */
  #power(on) {
    const hk = this.desc.caps.hkModes;
    const { ac } = this.link;
    if (on) {
      if (this.#running()) {
        return null;
      }
      return this.link.setAc({ on: true, mode: hk.includes(ac.mode) ? ac.mode : this.#lastMode() });
    }
    // Off from the main tile stops any cooling or heating mode, ticked or not. It leaves Dry and Fan Only alone:
    // they have their own switches.
    return this.#running() ? this.link.setAc({ on: false }) : null;
  }

  /** On in a mode the main tile answers for: Cool, Heat or Auto, ticked or not, and Dry or Fan Only without their own switch. */
  #running() {
    const { ac } = this.link;
    const main = this.desc.caps.mainModes ?? this.desc.caps.hkModes;
    return Boolean(ac.on) && main.includes(ac.mode);
  }

  #mode(mode) {
    if (!mode) {
      return null;
    }
    this.accessory.context.lastMode = mode;
    return mode === this.link.ac.mode ? null : this.link.setAc({ mode });
  }

  /**
   * How the temperature dial moves: the remote's own step, or whole degrees where the owner chose them over the
   * remote's half degrees. Never finer than the remote: a half degree it cannot set would only be refused or rounded.
   */
  #tempStep(range) {
    return tempStep(range, this.entry);
  }

  /**
   * A temperature from Apple Home. Some remotes take none in a mode (Auto on many, the Fan mode on all): Apple Home
   * cannot hide its dial there, so nothing is sent, the dial goes back, and the log says why once in a while.
   */
  #setTemp(v) {
    const mode = this.link.ac.on ? this.link.ac.mode : null;
    const modes = this.desc?.caps?.byMode ?? {};
    if (mode && modes[mode] && !modes[mode].temps) {
      if (Date.now() - (this.noTempSaid ?? 0) > 30_000) {
        this.noTempSaid = Date.now();
        this.log.info(`[${this.name}] ${mode} takes no temperature on this remote; nothing was sent.`);
      }
      this.#snap();
      return null;
    }
    return this.link.setAc({ targetTemperature: v, temperatureUnit: 'C' });
  }

  #measure(key, fallback) {
    const v = Number(this.link.pod?.measurements?.[key]);
    return Number.isFinite(v) ? v : fallback;
  }

  #switch(key, get, set) {
    const { Service, Characteristic: C } = this.hap;
    const svc = this.#service(Service.Switch, key, LABELS[key]);
    this.#bind(svc, C.On, get, (v) => set(Boolean(v)));
    return svc;
  }

  /** Gets or adds a service. Its name is the device's name, then a short label; set once, so a name changed in the Home app stays. */
  #service(type, subtype, label) {
    const { Characteristic: C } = this.hap;
    const full = label ? `${this.name} ${label}` : this.name;
    let svc = this.accessory.getServiceById(type, subtype);
    const fresh = !svc;
    if (!svc) {
      svc = this.accessory.addService(type, full, subtype);
    }
    if (fresh || this.renamed) {
      svc.setCharacteristic(C.Name, full);
      if (!svc.testCharacteristic(C.ConfiguredName)) {
        svc.addOptionalCharacteristic(C.ConfiguredName);
      }
      svc.setCharacteristic(C.ConfiguredName, full);
      if (!fresh) {
        this.told.push([svc, full]);
      }
    } else if (!svc.getCharacteristic(C.ConfiguredName).value) {
      // A part made before its name was kept here has an empty one, shown blank in apps such as Eve. It gets
      // the name Apple Home was given for it; a name changed in the Home app is never empty, so it is never touched.
      svc.updateCharacteristic(C.ConfiguredName, svc.getCharacteristic(C.Name).value || full);
    }
    this.wanted.add(svc);
    return svc;
  }

  /**
   * @param {'cloud'|'basic'|Function} [scope] 'basic' for power, mode and temperature (a local link carries
   *   them); 'cloud' for what only Sensibo's cloud knows, so a stale value is never shown as current.
   */
  #bind(svc, char, get, set, scope = 'cloud') {
    const { HapStatusError, HAPStatus } = this.hap;
    const c = svc.getCharacteristic(char);
    const ok = () => this.link.ok(typeof scope === 'function' ? scope() : scope);
    c.removeOnGet().removeOnSet();
    if (get) {
      c.onGet(() => {
        this.refreshSoon();
        if (!ok()) {
          throw new HapStatusError(HAPStatus.SERVICE_COMMUNICATION_FAILURE);
        }
        return get();
      });
      this.binds.push({ svc, char, get, ok });
    }
    if (set) {
      c.onSet(async (value) => {
        if (!ok()) {
          // Said in the log, so a press that does nothing is never a mystery.
          const basic = (typeof scope === 'function' ? scope() : scope) === 'basic';
          // A slider dragged sends many presses at once: one line per part every 30 seconds is enough.
          const said = (this.refusedAt ??= new Map());
          const last = said.get(svc) ?? 0;
          said.set(svc, Date.now());
          if (Date.now() - last < 30_000) {
            throw new HapStatusError(HAPStatus.SERVICE_COMMUNICATION_FAILURE);
          }
          this.log.warn(`${svc.getCharacteristic(this.hap.Characteristic.Name).value || this.name}: not sent — ${basic
            ? 'the device answers neither on the home network nor through Sensibo\'s cloud right now'
            : 'this part needs Sensibo\'s cloud, which cannot reach the device right now'}.`);
          throw new HapStatusError(HAPStatus.SERVICE_COMMUNICATION_FAILURE);
        }
        // The Home app is answered within two seconds. A command still on its way then (a device slow to answer
        // on the home network, a second try, the cloud's turn) is taken as accepted and goes on in the
        // background: the Home app shows "No Response" for an answer that takes some nine seconds, though the
        // command lands. One that fails after that is said in the log, and the tile goes back to what is true.
        const answerMs = this.answerMs ?? ANSWER_MS;
        let work;
        const askedAt = Date.now();
        try {
          work = Promise.resolve(set(value));
        } catch (err) {
          work = Promise.reject(err);
        }
        const failed = (err, late) => {
          // A command carried by several characteristics at once (power and speed, say) fails once: one line.
          if (!err.said) {
            err.said = true;
            this.log.warn(`[${this.name}] ${err.change ? `${err.change} — ` : ''}not done${err.second ? ', at the second try too' : ''} (${err.message}).${!late
              ? '' : err.second || err.unasked ? ' Its tile was put back to what the device reports.'
                : ` The Home app had been answered after ${answerMs / 1000} s; its tile was put back to what the device reports.`}`);
          }
        };
        let timer;
        const first = await Promise.race([
          work.then(() => 'done', (err) => ({ err })),
          new Promise((resolve) => { timer = setTimeout(() => resolve('late'), answerMs); }),
        ]);
        clearTimeout(timer);
        if (first === 'late') {
          // The command this press joined, when it is one for the unit: its line in the log says the Home app was answered first.
          const batch = this.link.lastBatch;
          if (batch && batch.madeAt >= askedAt) {
            batch.answeredMs = answerMs;
          }
          work.then(() => {}, (err) => {
            failed(err, true);
            try { this.refresh(); } catch { /* shown at the next reading */ }
          });
          return;
        }
        if (first?.err) {
          failed(first.err, false);
          throw new HapStatusError(HAPStatus.SERVICE_COMMUNICATION_FAILURE);
        }
      });
    }
  }

  /** Pushes the current state to HomeKit; a device that dropped off shows "No Response". */
  refresh() {
    const { HapStatusError, HAPStatus } = this.hap;
    if (this.history && this.link.reachable) {
      this.history.add(this.link.pod?.measurements);
    }
    if (this.link.reachable && this.desc?.caps.hkModes.includes(this.link.ac.mode)) {
      this.accessory.context.lastMode = this.link.ac.mode;
    }
    for (const { svc, char, get, ok } of this.binds) {
      try {
        svc.updateCharacteristic(char, ok() ? get() : new HapStatusError(HAPStatus.SERVICE_COMMUNICATION_FAILURE));
      } catch (err) {
        this.log.debug?.(`${this.name}: ${err.message}`);
      }
    }
  }
}

function preferred(list) {
  return list.includes('rangeFull') ? 'rangeFull' : MOVING(list)[0] ?? list[0];
}

/** HomeKit wants x.y.z; Sensibo gives names like SKY30046. */
function cleanVersion(v) {
  const digits = String(v ?? '').match(/\d+/g);
  return digits ? digits.slice(0, 3).map(Number).join('.') : '1.0.0';
}
