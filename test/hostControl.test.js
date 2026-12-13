import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { HapClient } from '../src/hap/client.js';
import { SensiboEasyPlatform } from '../src/platform.js';
import { pluginPaths, writeJson } from '../src/storage.js';
import { FakeCloud, fakeHomeKitDevice, makeApi, makeLog, pods, waitFor } from './support.js';

const open = [];
after(async () => {
  for (const stop of open.reverse()) {
    await stop();
  }
});

const KEY = 'KEY-123456789';

/** The plugin started the way Homebridge (or Easy Bridge, which runs Homebridge) starts it: at didFinishLaunching. */
async function launch(list, config = {}, { local = null } = {}) {
  const api = makeApi();
  const paths = pluginPaths(api.user.storagePath());
  writeJson(paths.account, { apiKey: KEY });
  if (local) {
    // On the home network alone the devices come from what the plugin kept, and each has its link.
    writeJson(paths.devices, { at: 1, pods: Object.fromEntries(list.map((p) => [p.id, p])) });
    writeJson(paths.local, local);
  }
  const cloud = new FakeCloud(list);
  cloud.reads = 0;
  const pods0 = cloud.pods.bind(cloud);
  cloud.pods = async () => { cloud.reads += 1; return pods0(); };
  const log = makeLog();
  const full = { platform: 'SensiboEasy', name: 'Sensibo Easy', mode: 'cloud', devices: list.map((p) => ({ id: p.id })), ...config };
  const platform = new SensiboEasyPlatform(log, full, api, { createCloud: () => cloud, watch: false, secondTryMs: 0, gatherMs: 20, pollMs: 3_600_000, retryMs: [50], findAddress: async () => null });
  api.emit('didFinishLaunching');
  await waitFor(() => platform.devices.size === list.length && [...platform.devices.values()].every((d) => d.link.pod));
  const subtypes = () => Object.fromEntries([...platform.devices].map(([id, d]) => [id, d.accessory.services.map((s) => s.subtype ?? '').sort()]));
  return { api, cloud, log, platform, subtypes, stop: () => platform.stop() };
}

/** Easy Bridge, as the app puts it in the process before loading the plugin. */
function fakeApp() {
  const app = { registered: [] };
  globalThis.easyBridge = { register: (name, provider) => app.registered.push({ name, provider }) };
  return app;
}

test('in Homebridge, with no globalThis.easyBridge, the plugin does nothing for Easy Bridge', async () => {
  delete globalThis.easyBridge;
  const t = await launch([pods.air(), pods.pure()]);
  assert.ok(!t.log.lines.some(([, m]) => /easy bridge/i.test(m)));
  const plain = t.subtypes();
  const listeners = [...t.platform.devices.values()].map((d) => d.link.listenerCount('change'));
  t.stop();

  // The same plugin inside the app shows the same parts in the Home app, and the app adds only its own listener.
  const app = fakeApp();
  const u = await launch([pods.air(), pods.pure()]);
  assert.deepEqual(u.subtypes(), plain);
  assert.deepEqual([...u.platform.devices.values()].map((d) => d.link.listenerCount('change')), listeners, 'nothing until the app asks');
  assert.equal(app.registered.length, 1);
  assert.ok(!u.log.lines.some(([, m]) => /easy ?bridge/i.test(m)), 'nothing about the app in the log');
  await app.registered[0].provider.list();
  assert.deepEqual([...u.platform.devices.values()].map((d) => d.link.listenerCount('change')), listeners.map((n) => n + 1));
  u.stop();
  delete globalThis.easyBridge;
});

test('list() gives every property the device has, read from what the plugin holds', async () => {
  const app = fakeApp();
  const t = await launch([pods.air(), pods.airPro(), pods.sky(), pods.pure(), pods.elements()], {
    devices: [{ id: 'AIR00001', features: { timer: true } }, { id: 'AIRQ0001' }, { id: 'SKY00001' }, { id: 'PURE0001' }, { id: 'ELEM0001' }],
  });
  assert.equal(app.registered[0].name, 'homebridge-sensibo-easy');
  const provider = app.registered[0].provider;
  const reads = t.cloud.reads;
  const all = await provider.list();
  await provider.list();
  assert.equal(t.cloud.reads, reads, 'list() asks neither the device nor Sensibo');
  const dev = (id) => all.find((x) => x.id === id);
  const feat = (id, key) => dev(id).features.find((f) => f.key === key);
  const keys = (id) => dev(id).features.map((f) => f.key);

  const air = dev('AIR00001');
  assert.equal(air.name, 'Majlis AC');
  assert.equal(air.uuid, t.platform.devices.get('AIR00001').accessory.UUID);
  assert.deepEqual(keys('AIR00001'), ['on', 'targetTemperature', 'mode', 'fanLevel', 'swing', 'horizontalSwing', 'light', 'climateReact', 'timer', 'temperature', 'humidity', 'filter']);
  assert.deepEqual(feat('AIR00001', 'on'), { key: 'on', label: 'Power', type: 'bool', value: false, inHome: true, group: 'main' });
  assert.deepEqual(feat('AIR00001', 'targetTemperature'), { key: 'targetTemperature', label: 'Target Temperature', type: 'number', value: 23, inHome: true, min: 16, max: 30, step: 1, unit: '°C', group: 'main' });
  assert.deepEqual(feat('AIR00001', 'mode').options, [
    { value: 'cool', label: 'Cool' }, { value: 'heat', label: 'Heat' }, { value: 'auto', label: 'Auto' }, { value: 'dry', label: 'Dry' }, { value: 'fan', label: 'Fan Only' }]);
  assert.deepEqual(feat('AIR00001', 'fanLevel').options.map((o) => o.label), ['Quiet', 'Low', 'Medium', 'High', 'Auto']);
  assert.equal(feat('AIR00001', 'fanLevel').value, 'auto');
  assert.deepEqual(feat('AIR00001', 'swing').options, [{ value: 'stopped', label: 'Stopped' }, { value: 'rangeFull', label: 'Full Range' }]);
  // inHome follows the plugin's settings: Swing L-R is off by default, the timer was ticked here, Climate React was not.
  assert.equal(feat('AIR00001', 'horizontalSwing').inHome, false);
  assert.equal(feat('AIR00001', 'timer').inHome, true);
  assert.equal(feat('AIR00001', 'climateReact').inHome, false);
  assert.equal(feat('AIR00001', 'light').label, 'Light Display');
  assert.deepEqual(feat('AIR00001', 'filter'), { key: 'filter', label: 'Filter', type: 'reading', value: 75, inHome: true, unit: '%', group: 'reading', readOnly: true });
  assert.equal(feat('AIR00001', 'temperature').value, 24.5);

  // A remote with no swing, no light and no filter: none of them is listed.
  assert.ok(!['swing', 'horizontalSwing', 'light', 'filter'].some((k) => keys('SKY00001').includes(k)));
  assert.equal(feat('SKY00001', 'mode'), undefined, 'one mode only: nothing to choose');

  // Air Pro and Elements: each reading, and the word the Sensibo app gives the air.
  assert.deepEqual(['tvoc', 'co2', 'airQuality'].map((k) => feat('AIRQ0001', k)?.value), [120, 640, 'Good']);
  assert.deepEqual(keys('ELEM0001'), ['temperature', 'humidity', 'tvoc', 'pm25', 'co2', 'etoh', 'airQuality']);
  assert.equal(feat('ELEM0001', 'etoh').inHome, false);
  assert.equal(feat('ELEM0001', 'co2').unit, 'ppm');

  // Pure: power, its speeds, its lamp and Pure Boost.
  assert.deepEqual(keys('PURE0001'), ['on', 'fanLevel', 'light', 'pureBoost', 'filter', 'airQuality']);
  assert.deepEqual(feat('PURE0001', 'light').options.map((o) => o.value), ['on', 'dim', 'off']);
  assert.equal(feat('PURE0001', 'light').label, 'Light');
  assert.ok(!t.log.lines.some(([, m]) => m.includes(KEY)));
  t.stop();
  delete globalThis.easyBridge;
});

test('set() goes the Home app\'s way: one command for changes made together, the Home tile follows, and onChange tells the app', async () => {
  const app = fakeApp();
  const t = await launch([pods.air(), pods.pure()]);
  const provider = app.registered[0].provider;
  const told = [];
  provider.onChange((id) => told.push(id));

  assert.equal(await provider.set('AIR00001', 'on', true), true);
  assert.deepEqual(t.cloud.calls.at(-1).slice(0, 2), ['setAcState', 'AIR00001']);
  assert.ok(told.includes('AIR00001'));

  const before = t.cloud.calls.length;
  const [temp, fan] = await Promise.all([provider.set('AIR00001', 'targetTemperature', 21), provider.set('AIR00001', 'fanLevel', 'high')]);
  assert.deepEqual([temp, fan], [21, 'high']);
  assert.equal(t.cloud.calls.length, before + 1, 'gathered into one command, as from the Home app');
  assert.equal(t.cloud.calls.at(-1)[2].targetTemperature, 21);
  assert.equal(t.cloud.calls.at(-1)[2].fanLevel, 'high');

  // The Home tile shows the change made from the app.
  const C = t.api.hap.Characteristic;
  const main = t.platform.devices.get('AIR00001').accessory.services.find((s) => s.subtype === 'main');
  assert.equal(await main.getCharacteristic(C.CoolingThresholdTemperature).handleGetRequest(), 21);

  // Already so: nothing is sent.
  const n = t.cloud.calls.length;
  assert.equal(await provider.set('AIR00001', 'fanLevel', 'high'), 'high');
  assert.equal(t.cloud.calls.length, n);

  assert.equal(await provider.set('AIR00001', 'climateReact', true), true);
  assert.deepEqual(t.cloud.calls.at(-1), ['setClimateReact', 'AIR00001', true]);
  assert.equal(await provider.set('PURE0001', 'pureBoost', true), true);
  assert.deepEqual(t.cloud.calls.at(-1), ['setPureBoost', 'PURE0001', true]);
  assert.equal(await provider.set('PURE0001', 'light', 'dim'), 'dim');

  await assert.rejects(provider.set('AIR00001', 'fanLevel', 'turbo'), /Fan takes one of: quiet, low, medium, high, auto/);
  await assert.rejects(provider.set('AIR00001', 'targetTemperature', 40), /Target Temperature takes 16 to 30°C/);
  await assert.rejects(provider.set('AIR00001', 'temperature', 20), /is a reading/);
  await assert.rejects(provider.set('AIR00001', 'pureBoost', true), /Majlis AC has no pureBoost/);
  await assert.rejects(provider.set('NOPE', 'on', true), /No device NOPE/);

  // A refusal from Sensibo comes back as a clear error, and the Home tile goes back with it.
  t.cloud.refuse = true;
  await assert.rejects(provider.set('AIR00001', 'light', 'off'), /Light Display was not changed/);
  assert.ok(!t.log.lines.some(([, m]) => /easy ?bridge/i.test(m)), 'the app\'s own commands leave nothing about the app in the log');
  t.stop();
  delete globalThis.easyBridge;
});

test('on the home network alone, commands go over the link already open, and what only Sensibo\'s cloud carries cannot be changed', async () => {
  const dev = await fakeHomeKitDevice('thermostat');
  open.push(dev.stop);
  const pairing = await new HapClient(dev).pairSetup(dev.pin);
  const app = fakeApp();
  const t = await launch([pods.air()], { mode: 'local' }, { local: { AIR00001: { hapId: dev.hapId, address: dev.address, port: dev.port, pairing } } });
  open.push(t.stop);
  const link = t.platform.devices.get('AIR00001').link;
  await waitFor(() => link.reachable);
  const provider = app.registered[0].provider;
  const air = (await provider.list())[0];
  const feat = (key) => air.features.find((f) => f.key === key);
  assert.deepEqual(feat('mode').options.map((o) => o.value), ['cool', 'heat', 'auto']);
  assert.equal(feat('fanLevel').readOnly, true);
  assert.equal(feat('fanLevel').value, null, 'not shown as current: only the cloud knows it');
  assert.equal(feat('climateReact').readOnly, true);
  assert.equal(feat('on').readOnly, undefined);
  const local = link.local;
  assert.equal(await provider.set('AIR00001', 'on', true), true);
  await waitFor(() => dev.wrote.length > 0);
  assert.deepEqual(dev.wrote[0], ['mode', 2]);
  assert.equal(link.local, local, 'the same link to the device, no new one');
  await assert.rejects(provider.set('AIR00001', 'climateReact', true), /needs Sensibo's cloud, and the plugin reaches Majlis AC on the home network alone/);
  assert.equal(t.cloud.calls.length, 0, 'Sensibo is never contacted');
  delete globalThis.easyBridge;
});

test('a device linked by its HomeKit code alone offers only what reaches it on the home network', async () => {
  const { DeviceLink } = await import('../src/deviceLink.js');
  const { makeProvider } = await import('../src/hostControl.js');
  const values = Array.from({ length: 15 }, (_, i) => 16 + i);
  const link = new DeviceLink('HK-AABBCCDDEEFF', { log: makeLog(), mode: 'local', retryMs: 0 });
  link.name = 'Hall AC';
  link.pod = {
    id: 'HK-AABBCCDDEEFF', homekitOnly: true, room: { name: 'Hall' }, connectionStatus: { isAlive: true }, measurements: { temperature: 25, humidity: 40 },
    acState: { on: false, mode: 'cool', targetTemperature: 24, temperatureUnit: 'C' },
    remoteCapabilities: { modes: { cool: { temperatures: { C: { values } } }, heat: { temperatures: { C: { values } } } } },
  };
  const platform = { config: { devices: [{ id: 'HK-AABBCCDDEEFF' }] }, log: makeLog(), devices: new Map([['HK-AABBCCDDEEFF', { link, accessory: { UUID: 'u-1', context: {} } }]]) };
  const [hall] = await makeProvider(platform).list();
  assert.deepEqual(hall.features.map((f) => f.key), ['on', 'targetTemperature', 'mode', 'temperature', 'humidity']);
  assert.deepEqual(hall.features.find((f) => f.key === 'mode').options.map((o) => o.value), ['cool', 'heat']);
});

test('an app that fails to take the devices, or a broken globalThis.easyBridge, never stops the plugin', async () => {
  globalThis.easyBridge = { register: () => { throw new Error('app not ready'); } };
  const t = await launch([pods.air()]);
  assert.ok(!t.log.lines.some(([, m]) => /easy ?bridge|app not ready/i.test(m)), 'nothing about the app in the log');
  assert.equal(t.platform.devices.get('AIR00001').link.reachable, true);
  t.stop();
  Object.defineProperty(globalThis, 'easyBridge', { configurable: true, get: () => { throw new Error('broken'); } });
  const u = await launch([pods.air()]);
  assert.equal(u.platform.devices.get('AIR00001').link.reachable, true);
  u.stop();
  delete globalThis.easyBridge;
});
