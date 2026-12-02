import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const here = path.dirname(fileURLToPath(import.meta.url));
export const root = path.resolve(here, '..');

const apiModule = await import(pathToFileURL(path.join(root, 'node_modules/homebridge/dist/api.js')).href);

export function tmpDir(prefix = 'se-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/** A real Homebridge API object (real HAP services), with registrations recorded. */
export function makeApi(storagePath = tmpDir()) {
  const api = new apiModule.HomebridgeAPI();
  Object.defineProperty(api, 'user', { value: { storagePath: () => storagePath, configPath: () => path.join(storagePath, 'config.json') } });
  api.registered = [];
  api.unregistered = [];
  api.registerPlatformAccessories = (plugin, platform, list) => api.registered.push(...list);
  api.unregisterPlatformAccessories = (plugin, platform, list) => api.unregistered.push(...list);
  api.updatePlatformAccessories = () => {};
  return api;
}

export function makeLog() {
  const log = Object.assign(() => {}, { lines: [], debug() {}, success() {} });
  for (const level of ['info', 'warn', 'error']) {
    log[level] = (m) => log.lines.push([level, m]);
  }
  return log;
}

export async function waitFor(check, timeoutMs = 3000, stepMs = 10) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await check();
    if (v) {
      return v;
    }
    if (Date.now() > end) {
      throw new Error('waitFor: timed out');
    }
    await new Promise((r) => setTimeout(r, stepMs));
  }
}

const acMode = (extra = {}) => ({
  temperatures: { C: { isNative: true, values: [16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30] }, F: { isNative: false, values: [61, 86] } },
  fanLevels: ['quiet', 'low', 'medium', 'high', 'auto'],
  swing: ['stopped', 'rangeFull'],
  horizontalSwing: ['stopped', 'rangeFull'],
  light: ['on', 'off'],
  ...extra,
});

/** Devices as Sensibo's API returns them, trimmed to what the plugin reads. */
export const pods = {
  air: () => ({
    id: 'AIR00001', productModel: 'skyplus', room: { name: 'Majlis AC' }, firmwareVersion: 'SKY30046', homekitSupported: true,
    connectionStatus: { isAlive: true },
    acState: { on: false, mode: 'cool', targetTemperature: 23, temperatureUnit: 'C', fanLevel: 'auto', swing: 'stopped', horizontalSwing: 'stopped', light: 'on' },
    remoteCapabilities: { modes: { cool: acMode(), heat: acMode(), auto: acMode(), dry: acMode({ fanLevels: ['low', 'auto'] }), fan: { fanLevels: ['low', 'medium', 'high'], swing: ['stopped', 'rangeFull'], light: ['on', 'off'], temperatures: {} } } },
    measurements: { temperature: 24.5, humidity: 41.2 },
    filtersCleaning: { acOnSecondsSinceLastFiltersClean: 270000, filtersCleanSecondsThreshold: 1080000, shouldCleanFilters: false },
    smartMode: { enabled: false, type: 'temperature' },
    timer: null,
    location: { id: 'loc1', occupancy: 'me' },
    motionSensors: [{ id: 'MS000001', isMainSensor: true, measurements: { motion: false, temperature: 24 }, connectionStatus: { isAlive: true } }],
  }),
  airPro: () => ({ ...pods.air(), id: 'AIRQ0001', productModel: 'airq', room: { name: 'Office AC' }, motionSensors: [], smartMode: null,
    measurements: { temperature: 23, humidity: 38, tvoc: 120, co2: 640 } }),
  sky: () => ({ ...pods.air(), id: 'SKY00001', productModel: 'skyv2', room: { name: 'Guest AC' }, homekitSupported: false, motionSensors: [], filtersCleaning: null,
    remoteCapabilities: { modes: { cool: { temperatures: { C: { values: [18, 19, 20, 21, 22, 23, 24, 25, 26] } }, fanLevels: ['low', 'high'] } } },
    acState: { on: true, mode: 'cool', targetTemperature: 22, temperatureUnit: 'C', fanLevel: 'low' } }),
  pure: () => ({
    id: 'PURE0001', productModel: 'pure', room: { name: 'Bedroom Pure' }, connectionStatus: { isAlive: true },
    acState: { on: true, mode: 'fan', fanLevel: 'low', light: 'on' },
    remoteCapabilities: { modes: { fan: { temperatures: {}, fanLevels: ['low', 'high'], light: ['on', 'dim', 'off'] } } },
    measurements: { pm25: 1 }, pureBoostConfig: { enabled: false },
    filtersCleaning: { acOnSecondsSinceLastFiltersClean: 10, filtersCleanSecondsThreshold: 100, shouldCleanFilters: false },
  }),
  elements: () => ({
    id: 'ELEM0001', productModel: 'elements', room: { name: 'Living Air' }, connectionStatus: { isAlive: true },
    measurements: { temperature: 22.4, humidity: 44, tvoc: 90, co2: 520, pm25: 8, etoh: 0.1 },
  }),
};

/** Sensibo's cloud as the plugin calls it. Every call is recorded. */
export class FakeCloud {
  constructor(list) {
    this.list = list;
    this.calls = [];
    this.fail = null;
  }

  async pods() {
    if (this.fail) {
      throw Object.assign(new Error('Sensibo did not answer (test).'), { kind: this.fail });
    }
    return structuredClone(this.list);
  }

  async setAcState(id, acState) {
    this.calls.push(['setAcState', id, acState]);
    const pod = this.list.find((p) => p.id === id);
    pod.acState = { ...pod.acState, ...acState };
    return { acState: pod.acState };
  }

  async setAcProperty(id, name, value) {
    this.calls.push(['setAcProperty', id, name, value]);
    if (this.refuse) {
      throw Object.assign(new Error('The device did not take the command.'), { kind: 'refused' });
    }
    const pod = this.list.find((p) => p.id === id);
    pod.acState = { ...pod.acState, [name]: value };
    return { acState: pod.acState };
  }
}
for (const name of ['assumePower', 'setClimateReact', 'setPureBoost', 'setTimer', 'clearTimer', 'resetFilter']) {
  FakeCloud.prototype[name] = async function record(...args) {
    this.calls.push([name, ...args]);
    return {};
  };
}

// ---- a real HomeKit accessory on this machine, standing in for a Sensibo that carries HomeKit ----
const hap = (await import(pathToFileURL(path.join(root, 'node_modules/@homebridge/hap-nodejs/dist/index.js')).href)).default;
let hapStorageSet = false;
// Test files run side by side in separate processes: each fake device takes a port the system says is free.
function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '0.0.0.0', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

/** @param {'thermostat'|'heaterCooler'|'purifier'} shape */
export async function fakeHomeKitDevice(shape = 'thermostat') {
  const { Accessory, Service, Characteristic: C, uuid, HAPStorage, Categories } = hap;
  if (!hapStorageSet) {
    HAPStorage.setCustomStoragePath(tmpDir('se-hap-'));
    hapStorageSet = true;
  }
  const port = await freePort();
  const mac = `AA:BB:CC:${String(port).padStart(6, '0').match(/../g).join(':')}`;
  const acc = new Accessory('Sensibo Air 0001', uuid.generate(`fake-${port}`));
  const wrote = [];
  let main;
  if (shape === 'thermostat') {
    main = acc.addService(Service.Thermostat, 'AC');
    main.getCharacteristic(C.TargetHeatingCoolingState).onSet((v) => { wrote.push(['mode', v]); });
    main.getCharacteristic(C.TargetTemperature).updateValue(23).onSet((v) => { wrote.push(['target', v]); });
    main.getCharacteristic(C.CurrentRelativeHumidity).updateValue(41);
  } else if (shape === 'heaterCooler') {
    main = acc.addService(Service.HeaterCooler, 'AC');
    main.getCharacteristic(C.Active).onSet((v) => { wrote.push(['active', v]); });
    main.getCharacteristic(C.TargetHeaterCoolerState).onSet((v) => { wrote.push(['mode', v]); });
    main.getCharacteristic(C.CoolingThresholdTemperature).updateValue(23).onSet((v) => { wrote.push(['target', v]); });
  } else {
    main = acc.addService(Service.AirPurifier, 'Pure');
    main.getCharacteristic(C.Active).onSet((v) => { wrote.push(['active', v]); });
  }
  if (shape !== 'purifier') {
    main.getCharacteristic(C.CurrentTemperature).updateValue(24.5);
  }
  await acc.publish({ username: mac, pincode: '123-45-678', port, category: Categories.THERMOSTAT, bind: '127.0.0.1', advertiser: 'bonjour-hap' });
  return { acc, main, C, wrote, port, address: '127.0.0.1', hapId: mac, pin: '12345678', stop: () => acc.unpublish() };
}
