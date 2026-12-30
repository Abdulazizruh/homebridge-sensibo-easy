import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { SensiboEasyPlatform } from '../src/platform.js';
import { pluginPaths, writeJson } from '../src/storage.js';
import { FakeCloud, makeApi, makeLog, pods, waitFor } from './support.js';

async function boot(list, config = {}, { key = 'KEY-123456789' } = {}) {
  const api = makeApi();
  const paths = pluginPaths(api.user.storagePath());
  if (key) {
    writeJson(paths.account, { apiKey: key });
  }
  const cloud = new FakeCloud(list);
  const log = makeLog();
  const full = { platform: 'SensiboEasy', name: 'Sensibo Easy', mode: 'cloud', devices: list.map((p) => ({ id: p.id })), ...config };
  const platform = new SensiboEasyPlatform(log, full, api, { createCloud: () => cloud, watch: false, secondTryMs: 0, gatherMs: 20, pollMs: 3_600_000 });
  await platform.start();
  const C = api.hap.Characteristic;
  const S = api.hap.Service;
  const acc = (id) => platform.devices.get(id).accessory;
  const svc = (id, sub) => acc(id).services.find((s) => s.subtype === sub);
  const get = (id, sub, ch) => svc(id, sub).getCharacteristic(ch).handleGetRequest();
  const set = (id, sub, ch, v) => svc(id, sub).getCharacteristic(ch).handleSetRequest(v);
  return { api, paths, cloud, log, platform, C, S, acc, svc, get, set, stop: () => platform.stop() };
}

test('each device becomes one accessory with the parts it reports', async () => {
  const t = await boot([pods.air(), pods.sky(), pods.pure(), pods.elements()]);
  assert.equal(t.api.registered.length, 4);
  const subs = (id) => t.acc(id).services.map((s) => s.subtype).filter(Boolean).sort();
  assert.deepEqual(subs('AIR00001'), ['dry', 'fan', 'fanMode', 'light', 'main', 'motion-MS000001']);
  assert.deepEqual(subs('SKY00001'), ['main']);
  assert.deepEqual(subs('PURE0001'), ['airQuality', 'light', 'main']);
  // As in the Samsung plugin: humidity and filter inside the air conditioner's own tile.
  const main = t.svc('AIR00001', 'main');
  assert.ok(main.testCharacteristic(t.C.CurrentRelativeHumidity) && main.testCharacteristic(t.C.FilterLifeLevel));
  assert.ok(t.svc('SKY00001', 'main').testCharacteristic(t.C.CurrentRelativeHumidity));
  assert.deepEqual(subs('ELEM0001'), ['airQuality', 'co2', 'humidity', 'temperature']);
  assert.equal(t.svc('AIR00001', 'main').UUID, t.S.HeaterCooler.UUID);
  assert.equal(t.svc('PURE0001', 'main').UUID, t.S.AirPurifier.UUID);
  assert.equal(t.svc('AIR00001', 'dry').getCharacteristic(t.C.Name).value, 'Majlis AC Dry');
  assert.equal(await t.get('AIR00001', 'main', t.C.CurrentTemperature), 24.5);
  assert.equal(await t.get('ELEM0001', 'co2', t.C.CarbonDioxideLevel), 520);
  t.stop();
});

test('changes made together go out as one command, and switching on resumes the last mode and speed', async () => {
  const t = await boot([pods.air()]);
  await Promise.all([
    t.set('AIR00001', 'main', t.C.Active, 1),
    t.set('AIR00001', 'main', t.C.CoolingThresholdTemperature, 21),
    t.set('AIR00001', 'main', t.C.RotationSpeed, 100),
  ]);
  assert.equal(t.cloud.calls.length, 1);
  // The 100 % Apple Home sends with a switch-on is no choice of the user's: the unit keeps its own speed.
  assert.deepEqual(t.cloud.calls[0][2], { on: true, mode: 'cool', fanLevel: 'auto', swing: 'stopped', horizontalSwing: 'stopped', light: 'on', targetTemperature: 21, temperatureUnit: 'C' });
  assert.equal(await t.get('AIR00001', 'main', t.C.Active), 1);
  assert.equal(await t.get('AIR00001', 'main', t.C.CurrentHeaterCoolerState), 3);
  t.stop();
});

test('fan speed 100 is Auto, Dry is a switch, and the main tile leaves Dry alone', async () => {
  const t = await boot([{ ...pods.air(), acState: { ...pods.air().acState, on: true, fanLevel: 'medium' } }]);
  assert.equal(await t.get('AIR00001', 'main', t.C.RotationSpeed), 50, 'Medium sits in the middle of the slider');
  await t.set('AIR00001', 'main', t.C.RotationSpeed, 100);
  assert.deepEqual(t.cloud.calls.at(-1), ['setAcProperty', 'AIR00001', 'fanLevel', 'auto'], 'the fan alone, never a whole state');
  await t.set('AIR00001', 'dry', t.C.On, true);
  assert.equal(t.cloud.calls.at(-1)[2].mode, 'dry');
  assert.equal(await t.get('AIR00001', 'dry', t.C.On), true);
  assert.equal(await t.get('AIR00001', 'main', t.C.Active), 0);
  const n = t.cloud.calls.length;
  await t.set('AIR00001', 'main', t.C.Active, 0);
  assert.equal(t.cloud.calls.length, n, 'off on the main tile does not stop Dry');
  await t.set('AIR00001', 'main', t.C.Active, 1);
  assert.equal(t.cloud.calls.at(-1)[2].mode, 'cool');
  t.stop();
});

test('the swing is on the fan strip, never on the main tile', async () => {
  for (const look of ['ac', 'thermostat']) {
    const t = await boot([pods.air()], { look });
    assert.equal(t.svc('AIR00001', 'main').testCharacteristic(t.C.SwingMode), false, look);
    assert.equal(t.svc('AIR00001', 'fan').UUID, t.S.Fanv2.UUID);
    await t.set('AIR00001', 'fan', t.C.SwingMode, 1);
    assert.equal(t.cloud.calls.at(-1)[2].swing, 'rangeFull');
    assert.equal(t.cloud.calls.at(-1)[2].on, true, 'starting the swing switches the AC on');
    await t.set('AIR00001', 'fan', t.C.RotationSpeed, 25);
    assert.equal(t.cloud.list[0].acState.fanLevel, 'low');
    // Auto and Manual above the slider: Auto is the device's own, Manual goes back to the last speed by hand.
    assert.equal(await t.get('AIR00001', 'fan', t.C.TargetFanState), 0);
    await t.set('AIR00001', 'fan', t.C.TargetFanState, 1);
    assert.equal(t.cloud.list[0].acState.fanLevel, 'auto');
    await t.set('AIR00001', 'fan', t.C.TargetFanState, 0);
    assert.equal(t.cloud.list[0].acState.fanLevel, 'low', 'back to the last speed chosen');
    const n = t.cloud.calls.length;
    await t.set('AIR00001', 'fan', t.C.Active, 0);
    assert.equal(t.cloud.calls.length, n, 'the strip cannot switch the AC off');
    t.stop();
  }
  const sky = await boot([pods.sky()]);
  assert.equal(sky.svc('SKY00001', 'fan'), undefined, 'no strip when the remote has no swing');
  sky.stop();
});

test('the light does not read as on while the air conditioner is off', async () => {
  const t = await boot([pods.air()]);
  assert.equal(await t.get('AIR00001', 'light', t.C.On), false);
  t.stop();
});

test('ticked parts appear, with Climate React, timer and filter reset reaching Sensibo', async () => {
  const t = await boot([pods.air()], { devices: [{ id: 'AIR00001', name: 'Majlis', timerMinutes: 30, features: { climateReact: true, timer: true, sync: true, swingH: true, humidity: false } }] });
  assert.equal(t.svc('AIR00001', 'humidity'), undefined);
  assert.equal(t.svc('AIR00001', 'main').testCharacteristic(t.C.CurrentRelativeHumidity), false, 'unticked: gone from the tile too');
  assert.equal(t.svc('AIR00001', 'climateReact').getCharacteristic(t.C.Name).value, 'Majlis Climate React');
  await t.set('AIR00001', 'climateReact', t.C.On, true);
  await t.set('AIR00001', 'timer', t.C.On, true);
  await t.set('AIR00001', 'sync', t.C.On, true);
  await t.set('AIR00001', 'main', t.C.ResetFilterIndication, 1);
  const names = t.cloud.calls.map((c) => c[0]);
  assert.deepEqual(names, ['setClimateReact', 'setTimer', 'assumePower', 'resetFilter']);
  assert.equal(t.cloud.calls[1][2], 30);
  assert.equal(t.cloud.calls[1][3].on, true, 'the timer flips the power');
  assert.equal(await t.get('AIR00001', 'climateReact', t.C.On), true);
  t.stop();
});

test('the thermostat look keeps the same commands and adds a fan tile that cannot switch off', async () => {
  const t = await boot([pods.air()], { look: 'thermostat', devices: [{ id: 'AIR00001', features: { heat: true } }] });
  assert.equal(t.svc('AIR00001', 'main').UUID, t.S.Thermostat.UUID);
  await t.set('AIR00001', 'main', t.C.TargetHeatingCoolingState, 1);
  assert.equal(t.cloud.calls.at(-1)[2].mode, 'heat');
  const n = t.cloud.calls.length;
  await t.set('AIR00001', 'fan', t.C.Active, 0);
  assert.equal(t.cloud.calls.length, n);
  await t.set('AIR00001', 'main', t.C.TargetHeatingCoolingState, 0);
  assert.equal(t.cloud.calls.at(-1)[2].on, false);
  t.stop();
});

test('a Pure switches on, changes speed and takes Pure Boost as its automatic mode', async () => {
  const t = await boot([pods.pure()]);
  await t.set('PURE0001', 'main', t.C.RotationSpeed, 100);
  assert.deepEqual(t.cloud.calls.at(-1), ['setAcProperty', 'PURE0001', 'fanLevel', 'high']);
  await t.set('PURE0001', 'main', t.C.TargetAirPurifierState, 1);
  assert.deepEqual(t.cloud.calls.at(-1), ['setPureBoost', 'PURE0001', true]);
  t.stop();
});

test('a Pure has its light as a bulb with a dim step, and the filter sits inside the main tile', async () => {
  const t = await boot([{ ...pods.pure(), acState: { ...pods.pure().acState, on: false } }, pods.air()]);
  const bulb = t.svc('PURE0001', 'light');
  assert.equal(bulb.UUID, t.S.Lightbulb.UUID);
  assert.equal(await t.get('PURE0001', 'light', t.C.On), true, 'the lamp is on although the fan is off');
  await t.set('PURE0001', 'light', t.C.Brightness, 30);
  assert.deepEqual(t.cloud.calls.at(-1), ['setAcProperty', 'PURE0001', 'light', 'dim'], 'the light alone, not a whole command');
  assert.equal(await t.get('PURE0001', 'light', t.C.Brightness), 50);
  await t.set('PURE0001', 'light', t.C.On, false);
  assert.deepEqual(t.cloud.calls.at(-1), ['setAcProperty', 'PURE0001', 'light', 'off']);
  assert.equal(await t.get('PURE0001', 'light', t.C.On), false, 'and it stays off');
  for (const id of ['PURE0001', 'AIR00001']) {
    assert.ok(t.svc(id, 'main').testCharacteristic(t.C.FilterLifeLevel), id);
    assert.equal(t.svc(id, 'filter'), undefined, `${id}: no separate filter tile`);
  }
  assert.equal(t.svc('AIR00001', 'light').UUID, t.S.Switch.UUID, 'an air conditioner keeps its Light Display switch');
  t.stop();
});

test('a device that drops off shows No Response, and comes back by itself', async () => {
  const t = await boot([pods.air()]);
  t.cloud.fail = 'away';
  await t.platform.poll(); await t.platform.poll(); await t.platform.poll();
  await assert.rejects(t.get('AIR00001', 'main', t.C.Active));
  await assert.rejects(t.set('AIR00001', 'main', t.C.Active, 1));
  t.cloud.fail = null;
  await t.platform.poll();
  assert.equal(await t.get('AIR00001', 'main', t.C.Active), 0);
  t.cloud.list[0].connectionStatus.isAlive = false;
  await t.platform.poll();
  await assert.rejects(t.get('AIR00001', 'main', t.C.Active));
  assert.equal(t.log.lines.filter(([l, m]) => l === 'warn' && !/not sent/.test(m)).length, 1, 'one line for the outage, not one per minute');
  assert.equal(t.log.lines.filter(([l, m]) => l === 'warn' && /not sent — the device answers neither/.test(m)).length, 1, 'the refused press is said once');
  t.stop();
});

test('a change of options applies without a restart, and a removed device leaves HomeKit', async () => {
  const t = await boot([pods.air(), pods.sky()]);
  const configPath = path.join(t.api.user.storagePath(), 'config.json');
  t.platform.overrides.configPath = configPath;
  t.platform.config = { ...t.platform.config, devices: [{ id: 'AIR00001', name: 'Majlis', features: { dry: false, climateReact: true } }] };
  t.platform.changes = {};
  await t.platform.reload();
  const did = t.platform.changes.AIR00001;
  assert.equal(did.renamed, 'Majlis');
  assert.ok(did.removed.some((n) => /Dry/.test(n)), 'says what left');
  assert.ok(did.added.length >= 1, 'says what came');
  assert.equal(t.svc('AIR00001', 'main').getCharacteristic(t.C.ConfiguredName).value, 'Majlis', 'the new name reaches the tile');
  assert.equal(t.svc('AIR00001', 'dry'), undefined);
  assert.ok(t.svc('AIR00001', 'climateReact'));
  assert.equal(t.svc('AIR00001', 'light').getCharacteristic(t.C.Name).value, 'Majlis Light Display');
  assert.equal(t.api.unregistered.length, 1);
  assert.equal(t.platform.devices.size, 1);
  t.stop();
});

test('a name changed in the Home app stays after a restart', async () => {
  const t = await boot([pods.air()]);
  const accessory = t.acc('AIR00001');
  t.svc('AIR00001', 'dry').updateCharacteristic(t.C.ConfiguredName, 'My Dry');
  t.stop();
  const again = new SensiboEasyPlatform(makeLog(), t.platform.config, t.api, { createCloud: () => t.cloud, watch: false, pollMs: 3_600_000 });
  again.configureAccessory(accessory);
  await again.start();
  assert.equal(accessory.services.find((s) => s.subtype === 'dry').getCharacteristic(t.C.ConfiguredName).value, 'My Dry');
  again.stop();
});

test('after an upgrade each accessory and part keeps its identity, so rooms, names, scenes and automations stay', async () => {
  const t = await boot([pods.air(), pods.pure()]);
  // The accessory's identity comes from the Sensibo device id alone: a changed formula would make new accessories.
  assert.equal(t.acc('AIR00001').UUID, '2c59e15d-4b81-4247-82c2-3772191e102b');
  const shape = (acc) => acc.services.map((s) => `${s.UUID}/${s.subtype ?? ''}`).sort();
  const before = new Map(['AIR00001', 'PURE0001'].map((id) => [id, { acc: t.acc(id), parts: shape(t.acc(id)) }]));
  const registered = t.api.registered.length;
  t.stop();
  const again = new SensiboEasyPlatform(makeLog(), t.platform.config, t.api, { createCloud: () => t.cloud, watch: false, pollMs: 3_600_000 });
  for (const { acc } of before.values()) {
    again.configureAccessory(acc);
  }
  await again.start();
  assert.equal(t.api.registered.length, registered, 'no accessory is added again');
  assert.equal(t.api.unregistered.length, 0, 'none is removed');
  for (const [id, b] of before) {
    assert.equal(again.devices.get(id).accessory, b.acc, 'the cached accessory itself is used');
    assert.deepEqual(shape(b.acc), b.parts, 'every part keeps its kind and its id');
  }
  again.stop();
});

test('a part with an empty name gets the name Apple Home was given, so apps like Eve show it; a chosen name stays', async () => {
  const t = await boot([pods.air()]);
  const accessory = t.acc('AIR00001');
  t.svc('AIR00001', 'dry').updateCharacteristic(t.C.ConfiguredName, '');
  t.svc('AIR00001', 'main').updateCharacteristic(t.C.ConfiguredName, 'My AC');
  t.stop();
  const again = new SensiboEasyPlatform(makeLog(), t.platform.config, t.api, { createCloud: () => t.cloud, watch: false, pollMs: 3_600_000 });
  again.configureAccessory(accessory);
  await again.start();
  const name = (sub) => accessory.services.find((s) => s.subtype === sub).getCharacteristic(t.C.ConfiguredName).value;
  assert.equal(name('dry'), accessory.services.find((s) => s.subtype === 'dry').getCharacteristic(t.C.Name).value);
  assert.ok(name('dry'));
  assert.equal(name('main'), 'My AC');
  again.stop();
});

test('without a key it says what to do once and adds nothing; the key is never logged', async () => {
  const t = await boot([pods.air()], {}, { key: null });
  assert.equal(t.platform.devices.size, 0);
  assert.equal(t.log.lines.length, 1);
  t.stop();
  const k = await boot([pods.air()]);
  assert.ok(!JSON.stringify(k.log.lines).includes('KEY-123456789'));
  assert.ok(fs.existsSync(k.paths.devices));
  assert.equal(fs.statSync(k.paths.account).mode & 0o777, 0o600);
  k.stop();
});

test('Heat is offered only where it is ticked, and Auto can be left out', async () => {
  for (const look of ['thermostat', 'heaterCooler']) {
    const t = await boot([pods.air()], { look, devices: [{ id: 'AIR00001', features: { auto: false } }] });
    const ch = look === 'thermostat' ? t.C.TargetHeatingCoolingState : t.C.TargetHeaterCoolerState;
    assert.deepEqual(t.svc('AIR00001', 'main').getCharacteristic(ch).props.validValues, look === 'thermostat' ? [0, 2] : [2], look);
    t.stop();
  }
  const plain = await boot([pods.air()], { look: 'thermostat' });
  assert.deepEqual(plain.svc('AIR00001', 'main').getCharacteristic(plain.C.TargetHeatingCoolingState).props.validValues, [0, 2, 3], 'no Heat until it is ticked');
  plain.stop();
  const all = await boot([pods.air()], { look: 'thermostat', devices: [{ id: 'AIR00001', features: { heat: true } }] });
  assert.deepEqual(all.svc('AIR00001', 'main').getCharacteristic(all.C.TargetHeatingCoolingState).props.validValues, [0, 1, 2, 3]);
  all.stop();
});

test('"Filter cleaned" is a press: it resets the count at Sensibo and springs back', async () => {
  const t = await boot([pods.air()], { devices: [{ id: 'AIR00001', features: { filterReset: true } }] });
  await t.set('AIR00001', 'filterReset', t.C.On, true);
  assert.deepEqual(t.cloud.calls.at(-1), ['resetFilter', 'AIR00001']);
  assert.equal(await t.get('AIR00001', 'filterReset', t.C.On), false);
  t.stop();
});

test('a saved name that is only the room\'s name is the old default: the device takes its new name; a typed name stays', async () => {
  const air = { ...pods.air(), room: { name: 'Living Door' } };
  const t = await boot([air], { devices: [{ id: 'AIR00001', name: 'Living Door' }] });
  assert.equal(t.acc('AIR00001').context.name, 'Living Door AC');
  assert.equal(t.svc('AIR00001', 'fan').getCharacteristic(t.C.Name).value, 'Living Door AC Fan');
  t.stop();
  const mine = await boot([air], { devices: [{ id: 'AIR00001', name: 'Salon' }] });
  assert.equal(mine.acc('AIR00001').context.name, 'Salon');
  mine.stop();
});

test('the fan scale follows the Sensibo app: Quiet at 0, Auto at 100, one equal stop per speed', async () => {
  const { fanPoints, fanStop, levelOf, speedOf } = await import('../src/fanScale.js');
  const air = ['quiet', 'low', 'medium', 'high'];
  assert.deepEqual(fanPoints(air, true), [0, 25, 50, 75, 100], 'Medium in the middle');
  assert.equal(fanStop(air, true), 25);
  assert.deepEqual(fanPoints(['low', 'medium', 'high'], false), [0, 50, 100]);
  assert.deepEqual(fanPoints(['low', 'medium', 'high'], true).map(Math.round), [0, 33, 67, 100]);
  assert.equal(levelOf(air, 0, true), 'quiet');
  assert.equal(levelOf(air, 25, true), 'low');
  assert.equal(levelOf(air, 50, true), 'medium');
  assert.equal(levelOf(air, 75, true), 'high');
  assert.equal(levelOf(air, 100, true), 'auto');
  assert.equal(levelOf(air, 30, true), 'low', 'a value off the stops (Siri, an automation) goes to the nearest speed');
  assert.equal(levelOf(air, 100, false), 'high', 'without Auto the strongest speed is the top');
  assert.equal(speedOf(air, 'auto', true), 100);
  assert.equal(speedOf(air, 'quiet', true), 0);
});

test('the fan sliders: 0 % is Quiet and keeps the AC on, a tap switches on with its own speed, Manual follows the slider', async () => {
  const t = await boot([pods.air()]);
  // A tap on the tile of an AC that is off: Apple Home adds 100 % — the unit keeps its own speed.
  await Promise.all([t.set('AIR00001', 'main', t.C.RotationSpeed, 100), t.set('AIR00001', 'main', t.C.Active, 1)]);
  assert.equal(t.cloud.calls.at(-1)[2].on, true);
  assert.equal(t.cloud.calls.at(-1)[2].fanLevel, 'auto', 'no jump to high on a switch-on');
  // Medium by hand, then the slider dragged to 0 %: Apple Home adds "inactive" a moment later.
  await t.set('AIR00001', 'main', t.C.RotationSpeed, 50);
  assert.equal(t.cloud.list[0].acState.fanLevel, 'medium');
  await t.set('AIR00001', 'main', t.C.RotationSpeed, 0);
  assert.equal(t.cloud.list[0].acState.fanLevel, 'quiet');
  const n = t.cloud.calls.length;
  await t.set('AIR00001', 'main', t.C.Active, 0);
  assert.equal(t.cloud.calls.length, n, 'the 0 % drag does not switch the AC off');
  assert.equal(t.cloud.list[0].acState.on, true);
  // The same drag with the "inactive" arriving first.
  await t.set('AIR00001', 'main', t.C.RotationSpeed, 50);
  await new Promise((r) => setTimeout(r, 3100));
  await Promise.all([t.set('AIR00001', 'main', t.C.Active, 0), t.set('AIR00001', 'main', t.C.RotationSpeed, 0)]);
  assert.equal(t.cloud.list[0].acState.on, true, 'off first, then 0 %: still Quiet, still on');
  assert.equal(t.cloud.list[0].acState.fanLevel, 'quiet');
  // From Auto, a move of the strip's slider comes with Manual: the slider's speed wins, not the last one.
  t.cloud.list[0].acState = { ...t.cloud.list[0].acState, fanLevel: 'auto' };
  await t.platform.poll();
  await new Promise((r) => setTimeout(r, 3100));
  await Promise.all([t.set('AIR00001', 'fan', t.C.TargetFanState, 0), t.set('AIR00001', 'fan', t.C.RotationSpeed, 30)]);
  assert.equal(t.cloud.list[0].acState.fanLevel, 'low');
  assert.equal(await t.get('AIR00001', 'main', t.C.RotationSpeed), 25, 'both sliders show the same step');
  assert.equal(await t.get('AIR00001', 'fan', t.C.RotationSpeed), 25);
  for (const sub of ['main', 'fan']) {
    assert.equal(Math.round(t.svc('AIR00001', sub).getCharacteristic(t.C.RotationSpeed).props.minStep * 100) / 100, 25, 'the slider moves in equal stops, one per speed');
  }
  // A real "off" later is off.
  await new Promise((r) => setTimeout(r, 3100));
  await t.set('AIR00001', 'main', t.C.Active, 0);
  assert.equal(t.cloud.list[0].acState.on, false);
  // The strip switches the AC on, never off.
  await t.set('AIR00001', 'fan', t.C.Active, 1);
  assert.equal(t.cloud.list[0].acState.on, true);
  t.stop();
});

test('a command carried by several parts that fails is said once', async () => {
  const t = await boot([pods.air()]);
  t.cloud.setAcState = async () => { throw new Error('Sensibo did not answer (AbortError).'); };
  await Promise.allSettled([
    t.set('AIR00001', 'main', t.C.Active, 1),
    t.set('AIR00001', 'main', t.C.CoolingThresholdTemperature, 21),
    t.set('AIR00001', 'fan', t.C.SwingMode, 1),
  ]);
  assert.equal(t.log.lines.filter(([l, m]) => l === 'warn' && /not done/.test(m)).length, 1);
  t.stop();
});

test('a fan change never carries an old "off": the unit that runs keeps running', async () => {
  const t = await boot([pods.air()]);
  // Sensibo switched the unit on (a command it had held), and this plugin has not heard yet.
  t.cloud.list[0].acState = { ...t.cloud.list[0].acState, on: true, fanLevel: 'medium' };
  await t.set('AIR00001', 'fan', t.C.RotationSpeed, 75);
  assert.deepEqual(t.cloud.calls.at(-1), ['setAcProperty', 'AIR00001', 'fanLevel', 'high']);
  assert.equal(t.cloud.list[0].acState.on, true, 'still on');
  t.stop();
});

test('Elements: Apple Home shows the air quality word the Sensibo app shows, by the limits of Sensibo itself', async () => {
  const { airQualityLevel } = await import('../src/describe.js');
  const el = (m) => ({ productModel: 'elements', measurements: { tvoc: 22, co2: 406, pm25: 0, etoh: 0.3, ...m } });
  assert.equal(airQualityLevel(el({ iaq: 58 })), 2, '58 is Good in the Sensibo app (0–100), Good in Apple Home');
  assert.equal(airQualityLevel(el({ iaq: 100 })), 2);
  assert.equal(airQualityLevel(el({ iaq: 120 })), 3, 'Moderate (100–150) is Fair');
  assert.equal(airQualityLevel(el({ iaq: 160 })), 5, 'High (150+) is Poor');
  // Without its score, the worst reading by the same limits.
  assert.equal(airQualityLevel(el({})), 2);
  assert.equal(airQualityLevel(el({ tvoc: 600 })), 3, 'TVOC 500–1500 ppb is Moderate');
  assert.equal(airQualityLevel(el({ pm25: 80 })), 5, 'PM2.5 above 75 is High');
  assert.equal(airQualityLevel(el({ co2: 1200 })), 3, 'CO2 1000–2000 is Moderate');
  assert.equal(airQualityLevel(el({ etoh: 25 })), 5, 'Ethanol above 20 ppm is High');
});

test('the settings page gets each device as it is: room readings, air quality and CO2, the purifier speed', async () => {
  const t = await boot([pods.air(), pods.pure(), pods.elements()]);
  await new Promise((r) => setTimeout(r, 50));
  const { readJson } = await import('../src/storage.js');
  const states = readJson(t.paths.running).states;
  assert.equal(states.AIR00001.hum, pods.air().measurements.humidity);
  assert.equal(states.ELEM0001.co2, 520);
  assert.ok(states.ELEM0001.aq >= 1 && states.ELEM0001.aq <= 5);
  assert.equal(states.PURE0001.fan, pods.pure().acState.fanLevel);
  t.stop();
});

test('live updates refused (an email-and-password sign-in): said once, and the regular read carries on', async () => {
  const { EventEmitter } = await import('node:events');
  const streams = [];
  const t = await boot([pods.air()], {}, { key: 'Bearer token-123456' });
  t.platform.overrides.createStream = () => { const s = new EventEmitter(); s.start = () => {}; s.stop = () => {}; streams.push(s); return s; };
  t.platform.stream = null;
  await t.platform.reload();
  streams[0].emit('refused');
  streams[0].emit('refused');
  const said = t.log.lines.filter(([, m]) => /not given to an email-and-password sign-in/.test(m));
  assert.equal(said.length, 1);
  t.stop();
});

test('each brand\'s remote is followed mode by mode: speeds, temperature step, modes without temperature, swing positions', async () => {
  const swing = ['stopped', 'rangeFull', 'fixedTop', 'fixedMiddle'];
  const half = Array.from({ length: 29 }, (_, i) => 16 + i / 2);
  const base = pods.air();
  const modes = base.remoteCapabilities.modes;
  const pod = {
    ...base,
    acState: { ...base.acState, on: true, mode: 'dry', fanLevel: 'low' },
    remoteCapabilities: { modes: { ...modes, cool: { ...modes.cool, swing, temperatures: { C: { values: half } } }, dry: { ...modes.dry, swing } } },
  };
  const t = await boot([pod], { devices: [{ id: 'AIR00001', swingOn: 'fixedTop', swingOff: 'fixedMiddle' }] });
  // Dry offers Low and Auto only: High from the slider becomes the nearest speed Dry has, and the log says so.
  await t.set('AIR00001', 'fan', t.C.RotationSpeed, 75);
  assert.deepEqual(t.cloud.calls.at(-1), ['setAcProperty', 'AIR00001', 'fanLevel', 'auto']);
  assert.ok(t.log.lines.some(([, m]) => /fan high is not offered in dry; auto is sent instead/.test(m)));
  // Half degrees where the remote has them.
  assert.equal(t.svc('AIR00001', 'main').getCharacteristic(t.C.CoolingThresholdTemperature).props.minStep, 0.5);
  // Swing on and off mean the positions chosen for this remote.
  await t.set('AIR00001', 'fan', t.C.SwingMode, 1);
  assert.equal(t.cloud.list[0].acState.swing, 'fixedTop');
  assert.equal(await t.get('AIR00001', 'fan', t.C.SwingMode), 1);
  await t.set('AIR00001', 'fan', t.C.SwingMode, 0);
  assert.equal(t.cloud.list[0].acState.swing, 'fixedMiddle');
  assert.equal(await t.get('AIR00001', 'fan', t.C.SwingMode), 0);
  // The Fan mode takes no temperature on this remote: a dial moved there sends nothing and says why.
  t.cloud.list[0].acState = { ...t.cloud.list[0].acState, mode: 'fan', on: true };
  await new Promise((r) => setTimeout(r, 4100)); // past the hold that keeps a just-sent state
  await t.platform.poll();
  const n = t.cloud.calls.length;
  await t.set('AIR00001', 'main', t.C.CoolingThresholdTemperature, 20);
  assert.equal(t.cloud.calls.length, n);
  assert.ok(t.log.lines.some(([, m]) => /fan takes no temperature on this remote; nothing was sent/.test(m)));
  t.stop();
});

test('the Home app is made to read every accessory again: two real changes, nothing left behind, and after parts are removed', async () => {
  const t = await boot([pods.air()]);
  t.platform.overrides.refreshMs = 30;
  const info = t.acc('AIR00001').getService(t.S.AccessoryInformation);
  const seen = [];
  t.acc('AIR00001').services.forEach((svc) => svc.on('service-configurationChange', () => seen.push(svc.UUID)));
  t.platform.refreshHome('test');
  assert.ok(info.testCharacteristic(t.C.HardwareRevision), 'a hidden detail is added');
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(info.testCharacteristic(t.C.HardwareRevision), false, 'and taken away again');
  assert.equal(seen.length, 2, 'two changes, so Apple Home fetches the list twice');
  assert.ok(t.log.lines.some(([, m]) => /Asking the Home app to read every accessory again \(test\)/.test(m)));
  t.platform.refreshHome('again');
  assert.equal(info.testCharacteristic(t.C.HardwareRevision), false, 'a second ask within 30 seconds is left out');
  t.stop();
});

test('a part turned off is taken away before Homebridge shows the saved accessory to Apple Home', async () => {
  const t = await boot([{ ...pods.air(), measurements: { ...pods.air().measurements, feelsLike: 24 } }], { devices: [{ id: 'AIR00001', features: { feelsLike: true } }] });
  const accessory = t.acc('AIR00001');
  assert.ok(accessory.services.some((s) => s.subtype === 'feelsLike'));
  t.stop();
  // Turned off since; at the next start Homebridge hands back the saved accessory, with Feels Like still in it.
  const again = new SensiboEasyPlatform(makeLog(), { ...t.platform.config, devices: [{ id: 'AIR00001', features: { feelsLike: false } }] }, t.api, { createCloud: () => t.cloud, watch: false, pollMs: 3_600_000, refreshAfterMs: 20 });
  again.configureAccessory(accessory);
  assert.equal(accessory.services.some((s) => s.subtype === 'feelsLike'), false, 'gone before the bridge is shown');
  await again.start();
  await new Promise((r) => setTimeout(r, 60));
  assert.ok(again.log.lines.some(([, m]) => /Asking the Home app to read every accessory again \(parts turned off were taken away at start\)/.test(m)));
  again.stop();
});

test('a part a mode lacks on this remote (no fan speed in Dry) is not sent, and the slider goes back', async () => {
  const base = pods.air();
  const modes = base.remoteCapabilities.modes;
  const pod = { ...base, acState: { ...base.acState, on: true, mode: 'dry', fanLevel: 'low' },
    remoteCapabilities: { modes: { ...modes, dry: { ...modes.dry, fanLevels: [] } } } };
  const t = await boot([pod]);
  const n = t.cloud.calls.length;
  await t.set('AIR00001', 'fan', t.C.RotationSpeed, 75);
  assert.equal(t.cloud.calls.length, n, 'nothing sent');
  assert.ok(t.log.lines.some(([, m]) => /dry takes no fan speed on this remote; nothing was sent/.test(m)));
  assert.equal(t.platform.devices.get('AIR00001').link.busy, 0);
  // The next command still goes.
  await t.set('AIR00001', 'fan', t.C.SwingMode, 1);
  assert.equal(t.cloud.list[0].acState.swing, 'rangeFull');
  t.stop();
});

test('whole degrees can be chosen on a remote that takes half degrees, never half degrees on one that takes whole ones', async () => {
  const half = Array.from({ length: 29 }, (_, i) => 16 + i / 2);
  const base = pods.air();
  const modes = base.remoteCapabilities.modes;
  const pod = { ...base, remoteCapabilities: { modes: { ...modes, cool: { ...modes.cool, temperatures: { C: { values: half } } } } } };
  const step = async (devices, p = pod) => {
    const t = await boot([p], { devices });
    const v = t.svc('AIR00001', 'main').getCharacteristic(t.C.CoolingThresholdTemperature).props.minStep;
    t.stop();
    return v;
  };
  assert.equal(await step([{ id: 'AIR00001' }]), 0.5, 'the remote\'s own half degree by default');
  assert.equal(await step([{ id: 'AIR00001', tempStep: 1 }]), 1, 'whole degrees when chosen');
  assert.equal(await step([{ id: 'AIR00001', tempStep: 1 }], pods.air()), 1, 'a whole-degree remote stays whole');
  const f = { ...base, remoteCapabilities: { modes: { ...modes, cool: { ...modes.cool, temperatures: { F: { values: Array.from({ length: 26 }, (_, i) => 61 + i) } } } } } };
  assert.equal(await step([{ id: 'AIR00001', tempStep: 1 }], f), 0.5, 'a Fahrenheit remote keeps about one degree Fahrenheit');
});

test('a device the Home app draws by another part: known from the numbers the bridge gives, told once, and put right only when asked', async () => {
  const { IdentifierCache } = await import('../node_modules/@homebridge/hap-nodejs/dist/lib/model/IdentifierCache.js');
  const list = [pods.air(), pods.pure(), pods.elements()];
  const t = await boot(list, { look: 'thermostat', devices: list.map((p) => ({ id: p.id, features: p.id === 'AIR00001' ? { history: true } : {} })) });
  t.platform.overrides.mainFirstMs = 60;
  t.platform.overrides.mainFirstBeatMs = 5;
  // The bridge as Homebridge runs it: it numbers every part, keeps the numbers, and forgets those of parts that are gone.
  const bridge = new t.api.hap.Bridge('Bridge', t.api.hap.uuid.generate('bridge'));
  bridge._identifierCache = new IdentifierCache('0E:00:00:00:00:01');
  bridge._identifierCache.save = () => {};
  for (const d of t.platform.devices.values()) {
    bridge.addBridgedAccessory(d.accessory._associatedHAPAccessory ?? d.accessory);
  }
  const number = () => bridge._assignIDs(bridge._identifierCache);
  const h = (id) => t.platform.devices.get(id).handler;
  const tiles = (id) => t.acc(id).services.filter((s) => s.subtype);
  const lowest = (id) => [...tiles(id)].sort((a, b) => a.iid - b.iid)[0].subtype;
  const beat = () => JSON.parse(fs.readFileSync(t.paths.running, 'utf8'));
  const told = () => t.log.lines.filter(([, m]) => /draws it by another part/.test(m));

  assert.equal(h('AIR00001').drawnBy, null, 'not known before the bridge has numbered the parts');
  number();
  for (const id of ['AIR00001', 'PURE0001', 'ELEM0001']) {
    assert.equal(lowest(id), id === 'ELEM0001' ? 'temperature' : 'main', `${id}: the main part is made first`);
    assert.equal(h(id).drawnBy, null);
  }

  // The other look chosen later: the main part is new, numbered after every other part.
  t.platform.config.look = 'ac';
  await t.platform.reload();
  number();
  assert.equal(t.acc('AIR00001').services[1].subtype, 'main', 'first in order');
  assert.equal(lowest('AIR00001'), 'fan', 'and still not the lowest-numbered: what the Home app goes by');
  assert.equal(h('AIR00001').drawnAs, 'fan');
  // A monitor's temperature turned off and on again: the same thing.
  const elem = t.platform.config.devices.find((d) => d.id === 'ELEM0001');
  elem.features = { temperature: false };
  await t.platform.reload();
  number();
  assert.equal(h('ELEM0001').drawnBy, null, 'no main part, nothing to put right');
  elem.features = {};
  await t.platform.reload();
  number();
  assert.equal(h('ELEM0001').drawnAs, 'sensor');
  assert.equal(h('PURE0001').drawnBy, null);

  // Told once in the log and to the settings page; nothing is changed by itself.
  const subsBefore = tiles('AIR00001').map((s) => s.subtype).sort();
  const numbersBefore = Object.fromEntries(tiles('AIR00001').map((s) => [s.subtype, s.iid]));
  t.platform.beatNow();
  t.platform.beatNow();
  assert.equal(told().length, 2, 'one line for each device, once');
  assert.deepEqual(beat().drawnWrong.map((x) => [x.id, x.as]), [['AIR00001', 'fan'], ['ELEM0001', 'sensor']]);
  number();
  assert.deepEqual(Object.fromEntries(tiles('AIR00001').map((s) => [s.subtype, s.iid])), numbersBefore, 'untouched until asked');

  // Put right when asked. The bridge renumbers a second after the parts are taken out: here, in the middle of the wait.
  const main = t.svc('AIR00001', 'main');
  const mainNumber = main.iid;
  const run = t.platform.mainFirst();
  await new Promise((r) => { setTimeout(r, 20); });
  assert.deepEqual(tiles('AIR00001').map((s) => s.subtype), ['main'], 'the other parts are out');
  number();
  assert.equal(await run, 2);
  number();
  assert.equal(t.svc('AIR00001', 'main'), main);
  assert.equal(main.iid, mainNumber, 'the main part keeps its number: room, name and automations stay');
  assert.deepEqual(tiles('AIR00001').map((s) => s.subtype).sort(), subsBefore, 'the same parts as before');
  assert.ok(tiles('AIR00001').every((s) => s === main || s.iid > mainNumber), 'every other part is numbered after it');
  assert.ok(t.acc('AIR00001').services.some((s) => /^E863F007/i.test(s.UUID)), 'history is back');
  assert.equal(lowest('ELEM0001'), 'temperature');
  assert.equal(h('AIR00001').drawnBy, null);
  assert.equal(h('ELEM0001').drawnBy, null);
  // The new parts answer as before.
  assert.equal(typeof await t.get('AIR00001', 'dry', t.C.On), 'boolean');
  await new Promise((r) => { setTimeout(r, 30); });
  assert.deepEqual(beat().drawnWrong, []);
  assert.equal(await t.platform.mainFirst(), 0, 'nothing left to do');
  assert.equal(told().length, 2);
  t.stop();
});

test('a slow command: the Home app is answered in time, the command goes on, and a late failure puts the tile back', async () => {
  const t = await boot([pods.air()]);
  const h = t.platform.devices.get('AIR00001').handler;
  h.answerMs = 400; // longer than the moment a power-off waits for a speed drag, as the real two seconds are
  const real = t.cloud.setAcState.bind(t.cloud);
  let delay = 0;
  let fail = false;
  t.cloud.setAcState = async (...args) => {
    await new Promise((r) => { setTimeout(r, delay); });
    if (fail) {
      throw new Error('Sensibo did not answer (test).');
    }
    return real(...args);
  };
  const lines = (re) => t.log.lines.filter(([, m]) => re.test(m)).map(([, m]) => m);
  const active = () => t.svc('AIR00001', 'main').getCharacteristic(t.C.Active).value;

  // Quick, as nearly always: answered when done, and the line is the usual one.
  let at = Date.now();
  await t.set('AIR00001', 'main', t.C.Active, 1);
  assert.ok(Date.now() - at < 300);
  assert.equal(lines(/sent: on/).length, 1);
  assert.doesNotMatch(lines(/sent: on/)[0], /answered after/);

  // Slow, then done: answered at the limit, shown as asked, and the line gives the real time and says so.
  delay = 700;
  at = Date.now();
  await t.set('AIR00001', 'main', t.C.Active, 0);
  const waited = Date.now() - at;
  assert.ok(waited >= 390 && waited < 650, `answered after ${waited} ms`);
  assert.equal(active(), 0, 'shown as asked while the command travels');
  assert.equal(lines(/sent: off/).length, 0, 'still on its way');
  await new Promise((r) => { setTimeout(r, 900); });
  assert.match(lines(/sent: off/)[0], /0\.7 s, cloud; the Home app was answered after 0\.4 s/);
  assert.equal(active(), 0);
  assert.equal(t.cloud.list[0].acState.on, false, 'the command landed');

  // Slow, then refused: answered at the limit, one line says it, and the tile goes back to what is true.
  fail = true;
  await t.set('AIR00001', 'main', t.C.Active, 1);
  assert.equal(active(), 1);
  await new Promise((r) => { setTimeout(r, 900); });
  assert.equal(active(), 0, 'back to what the device reports');
  const said = lines(/not done/);
  assert.equal(said.length, 1);
  assert.match(said[0], /on, cool — not done \(Sensibo did not answer \(test\)\.\)\. The Home app had been answered after 0\.4 s; its tile was put back/);

  // Quick and refused: as before, the Home app is told at once.
  delay = 0;
  await assert.rejects(t.set('AIR00001', 'main', t.C.Active, 1));
  assert.equal(lines(/not done/).length, 2);
  assert.doesNotMatch(lines(/not done/)[1], /answered after/);
  t.stop();
});

test('a command that fails for a passing reason: the Home app is answered, the tile stays as asked, and the second try decides', async () => {
  const t = await boot([pods.air()]);
  const d = t.platform.devices.get('AIR00001');
  d.handler.answerMs = 100;
  d.link.retryMs = 250;
  const real = t.cloud.setAcState.bind(t.cloud);
  let fails = 1;
  t.cloud.setAcState = async (...a) => {
    if (fails > 0) {
      fails -= 1;
      throw Object.assign(new Error('Sensibo did not answer (test).'), { kind: 'away' });
    }
    return real(...a);
  };
  const lines = (re) => t.log.lines.filter(([, m]) => re.test(m)).map(([, m]) => m);
  const active = () => t.svc('AIR00001', 'main').getCharacteristic(t.C.Active).value;
  const pause = (ms) => new Promise((r) => { setTimeout(r, ms); });

  // Failed at once, done at the second try: the Home app is not told of a failure that did not last.
  let at = Date.now();
  await t.set('AIR00001', 'main', t.C.Active, 1);
  assert.ok(Date.now() - at < 200, 'answered at the limit, not after the wait');
  assert.equal(active(), 1);
  assert.equal(lines(/not done yet/).length, 1);
  await pause(400);
  assert.equal(t.cloud.list[0].acState.on, true);
  assert.equal(active(), 1);
  assert.match(lines(/sent: on/)[0], /at the second try/);
  assert.equal(lines(/— not done(,| \()/).length, 0);

  // Failed twice: one warning, worded for the second try, and the tile goes back.
  fails = 2;
  at = Date.now();
  await t.set('AIR00001', 'main', t.C.Active, 0);
  assert.ok(Date.now() - at < 600);
  await pause(800);
  assert.equal(active(), 1, 'back to what the device reports');
  const warned = t.log.lines.filter(([l, m]) => l === 'warn' && /not done/.test(m)).map(([, m]) => m);
  assert.equal(warned.length, 1);
  assert.match(warned[0], /off — not done, at the second try too \(Sensibo did not answer \(test\)\.\)\. Its tile was put back to what the device reports\.$/);
  t.stop();
});

test('a unit running in a mode that is not ticked shows as on, and "off" from the tile stops it', async () => {
  const offSent = (t, n) => t.cloud.calls.slice(n).some((c) => (c[0] === 'setAcProperty' && c[2] === 'on' && c[3] === false) || (c[0] === 'setAcState' && c[2].on === false));
  const heating = { ...pods.air(), acState: { ...pods.air().acState, on: true, mode: 'heat' } };

  // Heat is not ticked (the default): started with the remote, the AC tile still says it is on and heating.
  const t = await boot([structuredClone(heating)]);
  assert.deepEqual(t.svc('AIR00001', 'main').getCharacteristic(t.C.TargetHeaterCoolerState).props.validValues, [0, 2], 'Heat is not offered on the tile');
  assert.equal(await t.get('AIR00001', 'main', t.C.Active), 1);
  assert.equal(await t.get('AIR00001', 'main', t.C.CurrentHeaterCoolerState), 2, 'heating');
  assert.ok([0, 2].includes(await t.get('AIR00001', 'main', t.C.TargetHeaterCoolerState)), 'the mode shown is one the tile offers');
  let n = t.cloud.calls.length;
  await t.set('AIR00001', 'main', t.C.Active, 0);
  assert.ok(offSent(t, n), 'off reaches the unit');
  t.stop();

  // The thermostat look: the same.
  const th = await boot([structuredClone(heating)], { look: 'thermostat' });
  const target = th.svc('AIR00001', 'main').getCharacteristic(th.C.TargetHeatingCoolingState);
  assert.equal(await th.get('AIR00001', 'main', th.C.CurrentHeatingCoolingState), 1, 'heating');
  const shownMode = await th.get('AIR00001', 'main', th.C.TargetHeatingCoolingState);
  assert.notEqual(shownMode, 0, 'not shown as off');
  assert.ok(target.props.validValues.includes(shownMode), 'a value the tile offers');
  n = th.cloud.calls.length;
  await th.set('AIR00001', 'main', th.C.TargetHeatingCoolingState, 0);
  assert.ok(offSent(th, n), 'off reaches the unit');
  th.stop();

  // Dry without its own switch: the main tile answers for it.
  const drying = { ...pods.air(), acState: { ...pods.air().acState, on: true, mode: 'dry', fanLevel: 'low' } };
  const d = await boot([drying], { devices: [{ id: 'AIR00001', features: { dry: false } }] });
  assert.equal(d.svc('AIR00001', 'dry'), undefined);
  assert.equal(await d.get('AIR00001', 'main', d.C.Active), 1);
  n = d.cloud.calls.length;
  await d.set('AIR00001', 'main', d.C.Active, 0);
  assert.ok(offSent(d, n), 'off reaches the unit');
  d.stop();
});
