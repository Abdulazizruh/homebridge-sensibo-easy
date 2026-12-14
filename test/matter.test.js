import assert from 'node:assert/strict';
import { after, afterEach, before, test } from 'node:test';
import { SensiboEasyPlatform } from '../src/platform.js';
import { pluginPaths, writeJson } from '../src/storage.js';
import { levelAt, matterSpeeds } from '../src/matter/parts.js';
import { realMatter } from './support-matter.js';
import { FakeCloud, makeApi, makeLog, pods, tmpDir, waitFor } from './support.js';

let real;
// Where the Matter server cannot be built at all (no network stack for it), these are skipped and said so,
// rather than failed for a reason that is not the plugin's.
before(async () => { real = await realMatter(tmpDir()).catch(() => null); });
after(async () => { await real?.stop(); });
// One Matter server for every test, as one bridge has one: emptied between tests.
afterEach(async () => {
  const left = real?.server.getAccessories() ?? [];
  if (left.length) {
    await real.server.unregisterPlatformAccessories('x', 'y', left);
    // The server lets go of an accessory's endpoint a moment after it leaves the list; the next test registers
    // the same device again, which it refuses as already defined until then.
    await waitFor(() => real.server.getAccessories().length === 0);
    await new Promise((r) => { setTimeout(r, 300); });
  }
});

async function boot(list, config = {}, { withMatter = true, api = makeApi(), cloud = new FakeCloud(list) } = {}) {
  const paths = pluginPaths(api.user.storagePath());
  writeJson(paths.account, { apiKey: 'KEY-123456789' });
  if (withMatter) {
    Object.defineProperty(api, 'matter', { value: { ...real.matter, getAccessory: (uuid) => real.server.getAccessory(uuid) }, configurable: true });
    api.isMatterEnabled = () => true;
  }
  const log = makeLog();
  const full = { platform: 'SensiboEasy', name: 'Sensibo Easy', mode: 'cloud', devices: list.map((p) => ({ id: p.id })), ...config };
  const platform = new SensiboEasyPlatform(log, full, api, { createCloud: () => cloud, watch: false, secondTryMs: 0, gatherMs: 20, pollMs: 3_600_000, matterSweepMs: 20 });
  await platform.start();
  await new Promise((r) => { setTimeout(r, 80); });
  const at = (id, key) => platform.matterSide?.where(id, key) ?? {};
  const state = (id, key, cluster) => real.server.getAccessoryState(at(id, key).uuid, cluster, at(id, key).partId);
  const write = (id, key, cluster, attributes) => real.server.updateAccessoryState(at(id, key).uuid, cluster, attributes, at(id, key).partId, { callHandlers: true });
  const command = (id, key, cluster, name, args = {}) => real.server.triggerCommand(at(id, key).uuid, cluster, name, args, at(id, key).partId);
  const C = api.hap.Characteristic;
  const svc = (id, sub) => platform.devices.get(id).accessory.services.find((s) => s.subtype === sub);
  return { api, cloud, log, platform, at, state, write, command, C, svc, stop: () => platform.stop() };
}
const skipped = (t) => {
  if (!real) {
    t.skip('the Matter server could not be built here');
    return true;
  }
  return false;
};
const shape = (api) => api.registered.map((a) => [a.UUID, a.services.map((s) => `${s.UUID}/${s.subtype ?? ''}`).sort()]);

test('speeds over Matter keep the Sensibo app\'s order on 1 to 100, and the nearest is chosen', () => {
  assert.deepEqual(matterSpeeds(['quiet', 'low', 'medium', 'high']).map((s) => s.percent), [25, 50, 75, 100]);
  assert.equal(levelAt(['quiet', 'low', 'medium', 'high'], 60), 'low');
  assert.equal(levelAt(['quiet', 'low', 'medium', 'high'], 63), 'medium', 'a tie goes to the stronger');
  assert.equal(levelAt(['low', 'high'], 1), 'low');
});

test('HomeKit is the same with Matter switched on for the bridge and the devices left on HomeKit', async (t) => {
  if (skipped(t)) {
    return;
  }
  const list = [pods.air(), pods.pure(), pods.elements()];
  const plain = await boot(list, {}, { withMatter: false });
  const withIt = await boot(list);
  assert.deepEqual(shape(withIt.api), shape(plain.api));
  assert.equal(real.server.getAccessories().length, 0, 'nothing over Matter until it is chosen');
  plain.stop();
  withIt.stop();
});

test('without Matter on the bridge (or on a Homebridge that has none) a choice of Matter changes nothing', async () => {
  const list = [pods.air(), pods.pure(), pods.elements()];
  const plain = await boot(list, {}, { withMatter: false });
  const chosen = await boot(list, { via: 'matter', devices: list.map((p) => ({ id: p.id, via: 'both', matterGroup: false })) }, { withMatter: false });
  assert.equal(chosen.platform.matterSide, null);
  assert.deepEqual(shape(chosen.api), shape(plain.api));
  assert.equal(chosen.api.unregistered.length, 0);
  plain.stop();
  chosen.stop();
});

test('an air conditioner over Matter: one accessory with its parts, its modes, temperatures and speeds, one state with HomeKit', async (t) => {
  if (skipped(t)) {
    return;
  }
  const b = await boot([pods.air()], { via: 'both' });
  await waitFor(() => b.state('AIR00001', 'main', 'thermostat') !== undefined);
  const where = b.at('AIR00001', 'main');
  assert.ok(where.partId, 'held in one accessory with its parts');
  assert.deepEqual(['dry', 'fanMode', 'light', 'motion-MS000001'].map((k) => b.at('AIR00001', k).uuid), Array(4).fill(where.uuid));
  const th = b.state('AIR00001', 'main', 'thermostat');
  assert.equal(th.systemMode, 0, 'off');
  assert.equal(th.occupiedCoolingSetpoint, 2300);
  assert.equal(th.externalMeasuredIndoorTemperature, 2450, 'the room temperature, copied to localTemperature once the bridge is online');
  assert.equal(b.state('AIR00001', 'main', 'relativeHumidityMeasurement').measuredValue, 4120);
  assert.deepEqual([b.state('AIR00001', 'main', 'fanControl').fanMode, b.state('AIR00001', 'main', 'fanControl').percentSetting], [0, 0], 'the fan is off while the unit is');
  // Cool from Matter: the same command HomeKit would send, and HomeKit shows it too.
  await b.write('AIR00001', 'main', 'thermostat', { systemMode: 3 });
  await waitFor(() => b.cloud.calls.some((c) => c[2]?.on === true && c[2]?.mode === 'cool'));
  await waitFor(() => b.svc('AIR00001', 'main').getCharacteristic(b.C.Active).value === 1);
  await waitFor(() => b.state('AIR00001', 'main', 'fanControl').fanMode === 5, 2000);
  // A temperature between the remote's steps lands on one of them.
  await b.write('AIR00001', 'main', 'thermostat', { occupiedCoolingSetpoint: 2140 });
  await waitFor(() => b.cloud.calls.some((c) => c[2]?.targetTemperature === 21 || (c[0] === 'setAcProperty' && c[2] === 'targetTemperature' && c[3] === 21)));
  // A speed: 60 % is Low, the nearest of Quiet, Low, Medium, High.
  await b.write('AIR00001', 'main', 'fanControl', { percentSetting: 60 });
  await waitFor(() => b.cloud.calls.some((c) => c[2]?.fanLevel === 'low' || (c[2] === 'fanLevel' && c[3] === 'low')));
  // Dry from Matter: offered, since its switch is shown.
  await b.write('AIR00001', 'main', 'thermostat', { systemMode: 8 });
  await waitFor(() => b.cloud.calls.some((c) => c[2]?.mode === 'dry' || (c[2] === 'mode' && c[3] === 'dry')));
  // A switch part goes through HomeKit's own switch.
  await b.command('AIR00001', 'light', 'onOff', 'off');
  await waitFor(() => b.cloud.calls.some((c) => c[2]?.light === 'off' || (c[2] === 'light' && c[3] === 'off')));
  assert.deepEqual(b.log.lines.filter(([l, m]) => l === 'warn' && /Matter/.test(m)), []);
  b.stop();
});

test('a change from Sensibo (the remote, the app) reaches Matter as it reaches HomeKit', async (t) => {
  if (skipped(t)) {
    return;
  }
  const b = await boot([pods.air()], { via: 'both' });
  await waitFor(() => b.state('AIR00001', 'main', 'thermostat') !== undefined);
  const now = pods.air();
  b.platform.devices.get('AIR00001').link.apply({ ...now, acState: { ...now.acState, on: true, mode: 'heat', targetTemperature: 26, fanLevel: 'high' } }, Date.now() + 60_000);
  await waitFor(() => b.state('AIR00001', 'main', 'thermostat').systemMode === 3 || b.state('AIR00001', 'main', 'thermostat').systemMode === 4);
  // Heat is not ticked on this AC, so over Matter it is not offered either: the cooling point carries the temperature.
  assert.equal(b.state('AIR00001', 'main', 'thermostat').occupiedCoolingSetpoint, 2600);
  await waitFor(() => b.state('AIR00001', 'main', 'fanControl').percentSetting === 100);
  assert.equal(b.state('AIR00001', 'main', 'onOff').onOff, true);
  b.stop();
});

test('Heat ticked: Matter offers cooling and heating, with the heating range held under the cooling one', async (t) => {
  if (skipped(t)) {
    return;
  }
  // A remote that heats from 10° and cools from 18°, with five speeds, as some brands have.
  const pod = pods.air();
  pod.remoteCapabilities.modes.heat = { ...pod.remoteCapabilities.modes.heat, temperatures: { C: { values: Array.from({ length: 21 }, (_, i) => 10 + i) } }, fanLevels: ['quiet', 'low', 'medium', 'high', 'strong', 'auto'] };
  pod.remoteCapabilities.modes.cool = { ...pod.remoteCapabilities.modes.cool, temperatures: { C: { values: Array.from({ length: 13 }, (_, i) => 18 + i) } } };
  const b = await boot([pod], { via: 'both', devices: [{ id: 'AIR00001', features: { heat: true } }] });
  await waitFor(() => b.state('AIR00001', 'main', 'thermostat') !== undefined);
  const th = b.state('AIR00001', 'main', 'thermostat');
  assert.equal(th.controlSequenceOfOperation, 4);
  assert.deepEqual([th.minHeatSetpointLimit, th.minCoolSetpointLimit], [1000, 1800]);
  assert.ok(th.maxHeatSetpointLimit <= th.maxCoolSetpointLimit);
  await b.write('AIR00001', 'main', 'thermostat', { systemMode: 4 });
  await waitFor(() => b.cloud.calls.some((c) => c[2]?.mode === 'heat'));
  b.stop();
});

test('a device shown over Matter alone leaves HomeKit, and comes back when HomeKit is chosen again', async (t) => {
  if (skipped(t)) {
    return;
  }
  const first = await boot([pods.air()], {}, { withMatter: false });
  const accessory = first.platform.devices.get('AIR00001').accessory;
  first.stop();
  // Started again with the accessory HomeKit kept, now chosen for Matter alone: it is taken out of HomeKit.
  const api = makeApi();
  const config = { platform: 'SensiboEasy', name: 'Sensibo Easy', mode: 'cloud', devices: [{ id: 'AIR00001', via: 'matter' }] };
  Object.defineProperty(api, 'matter', { value: real.matter, configurable: true });
  api.isMatterEnabled = () => true;
  writeJson(pluginPaths(api.user.storagePath()).account, { apiKey: 'KEY-123456789' });
  const platform = new SensiboEasyPlatform(makeLog(), config, api, { createCloud: () => new FakeCloud([pods.air()]), watch: false, secondTryMs: 0, gatherMs: 20, pollMs: 3_600_000, matterSweepMs: 20 });
  platform.configureAccessory(accessory);
  await platform.start();
  assert.deepEqual(api.unregistered, [accessory]);
  assert.equal(api.registered.length, 0, 'nothing for HomeKit');
  await waitFor(() => real.server.getAccessories().length === 1);
  // Back to HomeKit: the same accessory, kept built all along, and nothing left over Matter.
  platform.config = { ...config, devices: [{ id: 'AIR00001', via: 'homekit' }] };
  await platform.reload();
  assert.deepEqual(api.registered, [accessory]);
  await waitFor(() => real.server.getAccessories().length === 0);
  platform.stop();
});

test('stopping the bridge leaves what Matter holds in place, with its rooms, for the next start', async (t) => {
  if (skipped(t)) {
    return;
  }
  const b = await boot([pods.air()], { via: 'both' });
  await waitFor(() => real.server.getAccessories().length === 1);
  b.stop();
  assert.equal(await b.platform.matterSide.sweep(), 0);
  await new Promise((r) => { setTimeout(r, 80); });
  assert.equal(real.server.getAccessories().length, 1);
});

test('Elements is one air quality sensor holding each of its readings', async (t) => {
  if (skipped(t)) {
    return;
  }
  const b = await boot([pods.elements()], { via: 'both' });
  await waitFor(() => b.state('ELEM0001', 'air', 'airQuality') !== undefined);
  assert.equal(b.at('ELEM0001', 'air').partId, undefined, 'one part: an accessory of its own');
  assert.equal(b.state('ELEM0001', 'air', 'carbonDioxideConcentrationMeasurement').measuredValue, 520);
  assert.equal(b.state('ELEM0001', 'air', 'pm25ConcentrationMeasurement').measuredValue, 8);
  assert.equal(b.state('ELEM0001', 'air', 'temperatureMeasurement').measuredValue, 2240);
  assert.equal(b.state('ELEM0001', 'air', 'relativeHumidityMeasurement').measuredValue, 4400);
  b.stop();
});

test('a Pure over Matter: a fan with its speeds, its air and its light; off and on from Matter', async (t) => {
  if (skipped(t)) {
    return;
  }
  const b = await boot([pods.pure()], { via: 'both' });
  await waitFor(() => b.state('PURE0001', 'main', 'fanControl') !== undefined);
  assert.equal(b.state('PURE0001', 'main', 'fanControl').percentSetting, 50, 'Low of Low and High');
  assert.ok(b.at('PURE0001', 'airQuality').uuid && b.at('PURE0001', 'light').uuid);
  await b.write('PURE0001', 'main', 'fanControl', { percentSetting: 100 });
  await waitFor(() => b.cloud.calls.some((c) => c[2]?.fanLevel === 'high' || (c[2] === 'fanLevel' && c[3] === 'high')));
  await b.write('PURE0001', 'main', 'fanControl', { fanMode: 0 });
  await waitFor(() => b.cloud.calls.some((c) => c[2]?.on === false || (c[2] === 'on' && c[3] === false)));
  b.stop();
});

test('its parts as separate accessories when the owner chooses, and the old whole is removed', async (t) => {
  if (skipped(t)) {
    return;
  }
  const b = await boot([pods.air()], { via: 'both' });
  await waitFor(() => b.state('AIR00001', 'main', 'thermostat') !== undefined);
  const whole = b.at('AIR00001', 'main').uuid;
  b.platform.config = { ...b.platform.config, devices: [{ id: 'AIR00001', matterGroup: false }] };
  await b.platform.reload();
  await waitFor(() => b.state('AIR00001', 'main', 'thermostat') !== undefined && !b.at('AIR00001', 'main').partId);
  assert.notEqual(b.at('AIR00001', 'main').uuid, b.at('AIR00001', 'light').uuid);
  await waitFor(() => !real.server.getAccessory(whole));
  b.stop();
});

test('putting the main part first in HomeKit leaves Matter as it is: the same accessory, bound to the new parts', async (t) => {
  if (skipped(t)) {
    return;
  }
  const { IdentifierCache } = await import('../node_modules/@homebridge/hap-nodejs/dist/lib/model/IdentifierCache.js');
  const x = await boot([pods.air()], { via: 'both', look: 'thermostat' });
  x.platform.overrides.mainFirstMs = 40;
  const bridge = new x.api.hap.Bridge('Bridge', x.api.hap.uuid.generate('bridge'));
  bridge._identifierCache = new IdentifierCache('0E:00:00:00:00:02');
  bridge._identifierCache.save = () => {};
  bridge.addBridgedAccessory(x.platform.devices.get('AIR00001').accessory._associatedHAPAccessory ?? x.platform.devices.get('AIR00001').accessory);
  const number = () => bridge._assignIDs(bridge._identifierCache);
  number();
  x.platform.config.look = 'ac';
  await x.platform.reload();
  await new Promise((r) => { setTimeout(r, 80); });
  number();
  const before = real.server.getAccessories().map((a) => a.UUID ?? a.uuid).sort();
  const place = x.at('AIR00001', 'dry');
  assert.equal(await x.platform.mainFirst(), 1);
  await new Promise((r) => { setTimeout(r, 80); });
  assert.deepEqual(real.server.getAccessories().map((a) => a.UUID ?? a.uuid).sort(), before, 'nothing added or removed over Matter');
  assert.deepEqual(x.at('AIR00001', 'dry'), place);
  // The Dry switch over Matter drives the part made anew.
  const sent = x.cloud.calls?.length ?? 0;
  await x.command('AIR00001', 'dry', 'onOff', 'on');
  await waitFor(() => x.svc('AIR00001', 'dry').getCharacteristic(x.C.On).value === true);
  assert.ok((x.cloud.calls?.length ?? 1) >= sent);
  x.stop();
});

test('a slow command from Matter is answered in time too, and still lands', async (t) => {
  if (skipped(t)) {
    return;
  }
  const x = await boot([pods.air()], { via: 'both' });
  x.platform.devices.get('AIR00001').handler.answerMs = 150;
  const real = x.cloud.setAcState.bind(x.cloud);
  x.cloud.setAcState = async (...args) => {
    await new Promise((r) => { setTimeout(r, 600); });
    return real(...args);
  };
  const at = Date.now();
  await x.command('AIR00001', 'dry', 'onOff', 'on');
  assert.ok(Date.now() - at < 500, `answered after ${Date.now() - at} ms`);
  await waitFor(() => x.cloud.list[0].acState.mode === 'dry' && x.cloud.list[0].acState.on === true);
  await waitFor(() => x.log.lines.some(([, m]) => /sent: on, dry .*the Home app was answered after 0\.15 s/.test(m)));
  x.stop();
});

test('a change made from the Easy Bridge app reaches Matter as a change from the Home app does', async (t) => {
  if (skipped(t)) {
    return;
  }
  const registered = [];
  globalThis.easyBridge = { register: (name, provider) => registered.push(provider) };
  try {
    const b = await boot([pods.air()], { via: 'both' });
    await waitFor(() => b.state('AIR00001', 'main', 'thermostat') !== undefined);
    // boot() starts the platform itself, without didFinishLaunching: the app is offered the devices here.
    const { offerToEasyBridge } = await import('../src/hostControl.js');
    const provider = offerToEasyBridge(b.platform);
    assert.equal(await provider.set('AIR00001', 'targetTemperature', 26), 26);
    assert.equal(await provider.set('AIR00001', 'on', true), true);
    await waitFor(() => b.state('AIR00001', 'main', 'onOff').onOff === true);
    await waitFor(() => b.state('AIR00001', 'main', 'thermostat').occupiedCoolingSetpoint === 2600);
    b.stop();
  } finally {
    delete globalThis.easyBridge;
  }
});

test('over Matter a remote that takes half degrees gets whole degrees by default, half when chosen, and HomeKit keeps half', async (t) => {
  if (skipped(t)) {
    return;
  }
  const pod = pods.air();
  for (const m of Object.values(pod.remoteCapabilities.modes)) {
    if (m.temperatures?.C) {
      m.temperatures.C.values = Array.from({ length: 29 }, (_, i) => 16 + i / 2);
    }
  }
  pod.acState = { ...pod.acState, on: true, mode: 'cool', targetTemperature: 24 };
  const b = await boot([pod], { via: 'both' });
  await waitFor(() => b.state('AIR00001', 'main', 'thermostat') !== undefined);
  // A tap down in Apple Home over Matter: 23.5 goes to 23, the next whole degree down.
  await b.write('AIR00001', 'main', 'thermostat', { occupiedCoolingSetpoint: 2350 });
  await waitFor(() => b.cloud.calls.some((c) => c[2]?.targetTemperature === 23));
  await waitFor(() => b.state('AIR00001', 'main', 'thermostat').occupiedCoolingSetpoint === 2300);
  // HomeKit's dial keeps the remote's half degree.
  assert.equal(b.svc('AIR00001', 'main').getCharacteristic(b.C.CoolingThresholdTemperature).props.minStep, 0.5);
  // Half a degree chosen for Matter: taken from the next command on, with nothing added again over Matter.
  const uuid = b.at('AIR00001', 'main').uuid;
  b.platform.config = { ...b.platform.config, devices: [{ id: 'AIR00001', matterTempStep: 0.5 }] };
  await b.platform.reload();
  assert.equal(b.at('AIR00001', 'main').uuid, uuid);
  await b.write('AIR00001', 'main', 'thermostat', { occupiedCoolingSetpoint: 2250 });
  await waitFor(() => b.cloud.calls.some((c) => c[2]?.targetTemperature === 22.5));
  b.stop();
});

test('over Matter the whole degree shows at once, while a slow command still travels', async (t) => {
  if (skipped(t)) {
    return;
  }
  const pod = pods.air();
  pod.acState = { ...pod.acState, on: true, mode: 'cool', targetTemperature: 24 };
  const b = await boot([pod], { via: 'both' });
  await waitFor(() => b.state('AIR00001', 'main', 'thermostat') !== undefined);
  const real = b.cloud.setAcState.bind(b.cloud);
  b.cloud.setAcState = async (...args) => {
    await new Promise((r) => { setTimeout(r, 2000); });
    return real(...args);
  };
  const at = Date.now();
  // A tap up in Apple Home: 24.5 is written; the dial must settle on 25 well before Sensibo answers.
  b.write('AIR00001', 'main', 'thermostat', { occupiedCoolingSetpoint: 2450 }).catch(() => {});
  await waitFor(() => b.state('AIR00001', 'main', 'thermostat').occupiedCoolingSetpoint === 2500, 1500);
  assert.ok(Date.now() - at < 1000, `settled after ${Date.now() - at} ms`);
  // And it stays there: nothing puts the half degree back while the command travels.
  const seen = new Set();
  for (let i = 0; i < 30; i += 1) {
    seen.add(b.state('AIR00001', 'main', 'thermostat').occupiedCoolingSetpoint);
    await new Promise((r) => { setTimeout(r, 50); });
  }
  assert.deepEqual([...seen], [2500], `shown meanwhile: ${[...seen].join(', ')}`);
  await waitFor(() => b.cloud.calls.some((c) => c[2]?.targetTemperature === 25), 4000);
  b.stop();
});
