import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { DeviceLink } from '../src/deviceLink.js';
import { HapClient, formatPin } from '../src/hap/client.js';
import { decode, encode } from '../src/hap/tlv.js';
import { LocalLink } from '../src/localLink.js';
import { SensiboEasyPlatform } from '../src/platform.js';
import { pluginPaths, writeJson } from '../src/storage.js';
import { FakeCloud, fakeHomeKitDevice, makeApi, makeLog, pods, waitFor } from './support.js';

const open = [];
after(async () => {
  for (const x of open) {
    await x();
  }
  // The HomeKit test accessories keep the network announcer alive.
  setTimeout(() => process.exit(process.exitCode ?? 0), 200).unref();
});

async function linked(shape) {
  const dev = await fakeHomeKitDevice(shape);
  open.push(dev.stop);
  const pairing = await new HapClient(dev).pairSetup(dev.pin);
  const record = { hapId: dev.hapId, address: dev.address, port: dev.port, pairing };
  return { dev, record };
}

async function localLink(shape) {
  const { dev, record } = await linked(shape);
  const local = new LocalLink(record, { log: makeLog(), name: 'Majlis', retryMs: [50] }).start();
  open.push(() => local.stop());
  await waitFor(() => local.ready);
  return { dev, record, local };
}

test('long values survive the pairing format, and the setup code is checked', () => {
  const big = Buffer.alloc(384, 7);
  const back = decode(encode([[6, 2], [3, big], [2, Buffer.from('salt')]]));
  assert.equal(back.get(6)[0], 2);
  assert.ok(back.get(3).equals(big));
  assert.equal(formatPin('123 45-678'), '123-45-678');
  assert.throws(() => formatPin('1234'), (e) => e.kind === 'code');
});

test('a wrong setup code is refused, the right one links, and a second controller is turned away', async () => {
  const dev = await fakeHomeKitDevice('thermostat');
  open.push(dev.stop);
  await assert.rejects(new HapClient(dev).pairSetup('11122333'), (e) => e.kind === 'code');
  const pairing = await new HapClient(dev).pairSetup(dev.pin);
  assert.equal(pairing.accessoryId, dev.hapId);
  await assert.rejects(new HapClient(dev).pairSetup(dev.pin), (e) => e.kind === 'taken');
  const c = new HapClient(dev);
  await c.verify(pairing);
  await c.unpair(pairing);
  await assert.rejects(c.verify(pairing), (e) => e.kind === 'unlinked');
});

test('a thermostat-shaped device: state is read, changes are written, events arrive', async () => {
  const { dev, local } = await localLink('thermostat');
  assert.deepEqual(local.state, { on: false, targetTemperature: 23, temperature: 24.5, humidity: 41 });
  assert.equal(local.canDo({ on: true, mode: 'cool', targetTemperature: 21, temperatureUnit: 'C' }), true);
  assert.equal(local.canDo({ fanLevel: 'high' }), false);
  assert.equal(local.canDo({ on: true, mode: 'dry' }), false);
  await local.set({ on: true, mode: 'cool', targetTemperature: 21 }, { on: false, mode: 'heat' });
  assert.deepEqual(dev.wrote, [['mode', 2], ['target', 21]]);
  assert.deepEqual({ on: local.state.on, mode: local.state.mode, t: local.state.targetTemperature }, { on: true, mode: 'cool', t: 21 });
  let changes = 0;
  local.on('change', () => { changes += 1; });
  dev.main.getCharacteristic(dev.C.CurrentTemperature).updateValue(26);
  await waitFor(() => local.state.temperature === 26);
  assert.ok(changes >= 1);
  await local.set({ on: false }, local.state);
  assert.deepEqual(dev.wrote.at(-1), ['mode', 0]);
});

test('heater-cooler and purifier shapes use their own controls', async () => {
  const hc = await localLink('heaterCooler');
  await hc.local.set({ on: true, mode: 'heat' }, { on: false, mode: 'cool' });
  assert.deepEqual(hc.dev.wrote, [['active', 1], ['mode', 1]]);
  // The cooling target is this shape's own control (kind 0D): read from the device and written to it.
  assert.equal(hc.local.state.targetTemperature, 23);
  await hc.local.set({ targetTemperature: 21 }, { on: true, mode: 'cool' });
  assert.deepEqual(hc.dev.wrote.at(-1), ['target', 21]);
  const pure = await localLink('purifier');
  assert.equal(pure.local.canDo({ on: true }), true);
  assert.equal(pure.local.canDo({ on: true, fanLevel: 'high' }), false);
  await pure.local.set({ on: true }, { on: false });
  assert.deepEqual(pure.dev.wrote, [['active', 1]]);
});

test('local first: the basics go to the device, the rest to the cloud, and a local failure falls back', async () => {
  const { dev, local } = await localLink('thermostat');
  const cloud = new FakeCloud([pods.air()]);
  const link = new DeviceLink('AIR00001', { cloud, log: makeLog(), gatherMs: 10, retryMs: 0, mode: 'hybrid' });
  link.apply(pods.air());
  link.setLocal(local);
  assert.equal(link.pod.measurements.temperature, 24.5);
  await link.setAc({ on: true, mode: 'cool', targetTemperature: 22, temperatureUnit: 'C' });
  assert.equal(cloud.calls.length, 0, 'no cloud call for the basics');
  assert.deepEqual(dev.wrote, [['mode', 2], ['target', 22]]);
  assert.equal(link.ac.on, true);
  await link.setAc({ fanLevel: 'high' });
  assert.equal(cloud.calls.length, 1, 'fan speed needs the cloud');
  assert.deepEqual(cloud.calls[0], ['setAcProperty', 'AIR00001', 'fanLevel', 'high']);
  // A dead session is replaced by a fresh one, and the command still goes on the home network.
  local.client.write = async () => { throw new Error('the session went quiet'); };
  await link.setAc({ targetTemperature: 21 });
  assert.equal(cloud.calls.length, 1, 'a fresh session carried it');
  assert.deepEqual(dev.wrote.at(-1), ['target', 21]);
  assert.equal(link.lastRoute, 'home network');
  // When the home network cannot take it at all, the cloud takes over and says so.
  const failing = async () => { throw new Error('boom'); };
  local.client.write = failing;
  local.reopen = async () => { local.client.write = failing; };
  await link.setAc({ on: false });
  assert.equal(cloud.calls.length, 2, 'the cloud took over');
  assert.equal(cloud.calls[1][2].on, false);
  assert.equal(link.lastRoute, 'cloud');
  // Neither way carries it: the command fails, and the reason names both ways, not only the last one tried.
  const realSet = cloud.setAcState;
  cloud.setAcState = async () => { throw Object.assign(new Error('Sensibo did not answer (test).'), { kind: 'away' }); };
  await assert.rejects(link.setAc({ on: true }), (err) => /Sensibo did not answer \(test\)/.test(err.message) && /home network did not take it \(boom\)/.test(err.message));
  cloud.setAcState = realSet;
  // A device that Sensibo shows as offline is not handed to the cloud: the command is refused and the tile goes back.
  link.apply({ ...pods.air(), acState: { ...link.ac }, connectionStatus: { isAlive: false } });
  await assert.rejects(link.setAc({ on: true }), /cannot reach the device/);
  assert.equal(cloud.calls.length, 2);
  assert.equal(link.ac.on, local.state.on, 'the tile shows what the device itself says');
});

test('local first keeps working with the internet down; local only never calls Sensibo', async () => {
  const { dev, local } = await localLink('thermostat');
  const cloud = new FakeCloud([pods.air()]);
  const hybrid = new DeviceLink('AIR00001', { cloud, log: makeLog(), gatherMs: 10, retryMs: 0, mode: 'hybrid' });
  hybrid.apply(pods.air());
  hybrid.setLocal(local);
  hybrid.missed(); hybrid.missed(); hybrid.missed();
  assert.equal(hybrid.cloudOk, false);
  assert.equal(hybrid.reachable, true, 'still reachable through the home network');
  await hybrid.setAc({ on: true, mode: 'heat' });
  assert.deepEqual(dev.wrote.at(-1), ['mode', 1]);
  hybrid.setLocal(null);
  assert.equal(hybrid.reachable, false);

  const only = new DeviceLink('AIR00001', { cloud, log: makeLog(), gatherMs: 10, retryMs: 0, mode: 'local' });
  only.pod = pods.air();
  assert.equal(only.reachable, false, 'no link, no answer');
  only.setLocal(local);
  assert.equal(only.reachable, true);
  await only.setAc({ targetTemperature: 25, temperatureUnit: 'C' });
  await assert.rejects(only.setAc({ fanLevel: 'low' }));
  await assert.rejects(only.run((c) => c.setClimateReact('AIR00001', true)));
  assert.equal(cloud.calls.length, 0);
});

test('a first link that does not open says why, once, and is tried again quickly', async () => {
  const { record } = await linked('thermostat');
  const log = makeLog();
  let tries = 0;
  // The first two tries reach nothing (a closed port), then the device answers.
  const local = new LocalLink(record, { log, name: 'Majlis', retryMs: [30, 60], createClient: (where) => { tries += 1; return new HapClient(tries <= 2 ? { ...where, port: 1, timeoutMs: 300 } : where); } }).start();
  open.push(() => local.stop());
  await waitFor(() => local.ready, 4000);
  const said = log.lines.filter(([, m]) => /Majlis: not linked on the home network yet \(.+\); trying again in \d+ s\./.test(m));
  assert.equal(said.length, 1, 'the reason is said once, not at every try');
  assert.equal(tries, 3);
  assert.ok(log.lines.some(([, m]) => /Majlis: linked on the home network\./.test(m)));
});

test('the links on the home network open one after another, not all at once', async () => {
  const a = await linked('thermostat');
  const b = await linked('thermostat');
  const api = makeApi();
  const paths = pluginPaths(api.user.storagePath());
  writeJson(paths.devices, { at: 1, pods: { AIR00001: pods.air(), SKY00001: pods.sky() } });
  writeJson(paths.local, { AIR00001: a.record, SKY00001: b.record });
  const platform = new SensiboEasyPlatform(makeLog(), { platform: 'SensiboEasy', mode: 'local', devices: [{ id: 'AIR00001' }, { id: 'SKY00001' }] }, api,
    { createCloud: () => new FakeCloud([]), watch: false, secondTryMs: 0, gatherMs: 10, retryMs: [50], findAddress: async () => null, localGapMs: 400 });
  await platform.start();
  open.push(() => platform.stop());
  const first = platform.devices.get('AIR00001').link;
  const second = platform.devices.get('SKY00001').link;
  await waitFor(() => first.reachable);
  assert.equal(second.reachable, false, 'the second waits for its turn');
  await waitFor(() => second.reachable, 3000);
});

test('the platform in local only: no key needed, every tile kept, cloud parts answer No Response, commands go to the device', async () => {
  const { dev, record } = await linked('thermostat');
  const api = makeApi();
  const paths = pluginPaths(api.user.storagePath());
  writeJson(paths.devices, { at: 1, pods: { AIR00001: pods.air(), SKY00001: pods.sky() } });
  writeJson(paths.local, { AIR00001: record });
  let clouds = 0;
  const platform = new SensiboEasyPlatform(makeLog(), { platform: 'SensiboEasy', mode: 'local', devices: [{ id: 'AIR00001' }, { id: 'SKY00001' }] }, api,
    { createCloud: () => { clouds += 1; return new FakeCloud([]); }, watch: false, secondTryMs: 0, gatherMs: 10, retryMs: [50], findAddress: async () => null });
  await platform.start();
  open.push(() => platform.stop());
  const C = api.hap.Characteristic;
  const air = platform.devices.get('AIR00001');
  // A change of mode removes no tile: rooms, names and automations stay.
  assert.ok(air.accessory.services.some((s) => s.subtype === 'fan'), 'the fan strip stays');
  await waitFor(() => air.link.reachable);
  await assert.rejects(air.accessory.services.find((s) => s.subtype === 'fan').getCharacteristic(C.RotationSpeed).handleGetRequest(), 'a cloud part shows No Response');
  const main = air.accessory.services.find((s) => s.subtype === 'main');
  assert.equal(await main.getCharacteristic(C.CurrentTemperature).handleGetRequest(), 24.5);
  await main.getCharacteristic(C.Active).handleSetRequest(1);
  await waitFor(() => dev.wrote.length > 0);
  assert.deepEqual(dev.wrote[0], ['mode', 2]);
  assert.equal(clouds, 0, 'Sensibo is never contacted');
  const sky = platform.devices.get('SKY00001');
  await assert.rejects(sky.accessory.services.find((s) => s.subtype === 'main').getCharacteristic(C.Active).handleGetRequest(), 'a device without a link shows No Response');
});

test('a link the device no longer accepts is reported once and not retried', async () => {
  const { dev, record } = await linked('thermostat');
  const c = new HapClient(dev);
  await c.verify(record.pairing);
  await c.unpair(record.pairing);
  const log = makeLog();
  const local = new LocalLink(record, { log, name: 'Majlis', retryMs: [20] }).start();
  open.push(() => local.stop());
  await waitFor(() => local.unlinked);
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(log.lines.filter(([l]) => l === 'warn').length, 1);
});

test('the settings page links a device with its code, shows no keys, and frees it again', async () => {
  const { UiServer } = await import('../homebridge-ui/server.js');
  const dev = await fakeHomeKitDevice('thermostat');
  open.push(dev.stop);
  const api = makeApi();
  const paths = pluginPaths(api.user.storagePath());
  writeJson(paths.devices, { at: 1, pods: { AIR00001: pods.air() } });
  const ui = Object.create(UiServer.prototype);
  ui.paths = paths;
  const ask = { deviceId: 'AIR00001', hapId: dev.hapId, address: dev.address, port: dev.port, name: 'Sensibo Air 0001' };
  await assert.rejects(ui.localPair({ ...ask, pin: '11122333' }), (e) => e.message === 'code');
  const status = await ui.localPair({ ...ask, pin: dev.pin });
  assert.deepEqual(status.local, { AIR00001: { name: 'Sensibo Air 0001', ready: null } });
  assert.ok(!JSON.stringify(status).includes('ltsk'));
  const { buildReport } = await import('../src/diagnostics.js');
  const { readJson } = await import('../src/storage.js');
  const record = readJson(paths.local).AIR00001;
  const report = buildReport({ paths, version: '0', config: {} });
  assert.match(report, /localLink=thermostat/);
  assert.ok(!report.includes(record.pairing.ltsk) && !report.includes(record.pairing.accessoryLtpk));
  const after = await ui.localUnpair({ deviceId: 'AIR00001' });
  assert.deepEqual(after.local, {});
  // Free again: a new controller can link.
  await new HapClient(dev).pairSetup(dev.pin);
});

test('unlinking a device that is away keeps the link, unless the owner asks to forget it anyway', async () => {
  const { UiServer } = await import('../homebridge-ui/server.js');
  const { readJson } = await import('../src/storage.js');
  const { dev, record } = await linked('thermostat');
  const api = makeApi();
  const paths = pluginPaths(api.user.storagePath());
  writeJson(paths.devices, { at: 1, pods: { AIR00001: pods.air() } });
  writeJson(paths.local, { AIR00001: { ...record, port: 1 } }); // nobody answers there
  const ui = Object.create(UiServer.prototype);
  ui.paths = paths;
  await assert.rejects(ui.localUnpair({ deviceId: 'AIR00001' }), (e) => e.message === 'unpairAway');
  assert.ok(readJson(paths.local).AIR00001, 'the link is kept');
  const status = await ui.localUnpair({ deviceId: 'AIR00001', force: true });
  assert.deepEqual(status.local, {});
  assert.ok(dev);
});

test('the search lists devices, not Homebridge\'s own bridges, and reads a setup code out of a HomeKit QR code', async () => {
  const { pickDevices } = await import('../homebridge-ui/server.js');
  const { codeFromQr } = await import('../src/hap/discover.js');
  const all = [
    { hapId: 'A', name: 'Sensibo Easy 8CDB', model: 'homebridge', address: '192.168.0.10', port: 1, paired: false, category: 2 },
    { hapId: 'B', name: 'Sensibo ac 624C', model: 'homebridge', address: '192.168.0.10', port: 2, paired: true, category: 2 },
    { hapId: 'C', name: 'Lamp', model: 'X', address: '192.168.0.30', port: 3, paired: false, category: 5 },
    { hapId: 'D', name: 'Sensibo Air 4F2A', model: 'Sensibo Air', address: '192.168.0.41', port: 4, paired: false, category: 9 },
    { hapId: 'E', name: 'Sensibo Air 91C0', model: 'Sensibo Air', address: '192.168.0.42', port: 5, paired: true, category: 9 },
    { hapId: 'F', name: 'Sensibo Pure 11AA', model: 'Sensibo Pure', address: '192.168.0.43', port: 6, paired: false, category: 19 },
  ];
  const out = pickDevices(all, new Set(['F']), new Set(['192.168.0.10']));
  assert.deepEqual(out.found.map((d) => d.hapId), ['D', 'C'], 'Sensibo first; bridges and the already-linked one left out');
  assert.deepEqual(out.linkedElsewhere, ['Sensibo Air 91C0']);
  assert.equal(out.seen, 3);
  const dev = await fakeHomeKitDevice('thermostat');
  open.push(dev.stop);
  assert.equal(codeFromQr(dev.acc.setupURI()), '123-45-678', 'the code a real accessory puts in its QR');
  assert.equal(codeFromQr('https://example.com'), null);
});

test('a device seen on the network is offered only to the Sensibo device it is, and is refused for another', async () => {
  const { ownerOf, tailOf, UiServer } = await import('../homebridge-ui/server.js');
  const mine = [
    { id: 'hall', macAddress: '34:15:13:41:4c:70' },
    { id: 'pure', macAddress: '34:15:13:9A:00:FE' },
    { id: 'old' },
  ];
  assert.equal(tailOf('Sensibo-414C70'), '414C70');
  assert.equal(tailOf('Sensibo Easy 8CDB'), null);
  assert.equal(ownerOf({ name: 'Sensibo-414C70' }, mine), 'hall');
  assert.equal(ownerOf({ name: 'Sensibo-9A00FF' }, mine), 'pure', 'the radio next to the known address is the same device');
  assert.equal(ownerOf({ name: 'Sensibo-777777' }, mine), null);
  assert.equal(ownerOf({ name: 'Lamp' }, mine), null);
  const api = makeApi();
  const paths = pluginPaths(api.user.storagePath());
  writeJson(paths.devices, { at: 1, pods: { hall: { ...pods.air(), id: 'hall', macAddress: mine[0].macAddress }, pure: { ...pods.air(), id: 'pure', macAddress: mine[1].macAddress } } });
  const ui = Object.create(UiServer.prototype);
  ui.paths = paths;
  ui.discover = async () => [
    { hapId: 'X1', name: 'Sensibo-414C70', model: 'Sensibo', address: '192.168.0.41', port: 80, paired: false, category: 9 },
    { hapId: 'X2', name: 'Sensibo-123456', model: 'Sensibo', address: '192.168.0.42', port: 80, paired: false, category: 9 },
  ];
  const out = await ui.localScan();
  assert.deepEqual(out.found.map((d) => [d.hapId, d.owner]), [['X1', 'hall'], ['X2', null]]);
  await assert.rejects(ui.localPair({ deviceId: 'pure', hapId: 'X1', address: '127.0.0.1', port: 9, name: 'Sensibo-414C70', pin: '12345678' }), (e) => e.message === 'otherDevice');
});

test('a device linked by its HomeKit code alone: no account, read from the device, controlled on the home network', async () => {
  const { UiServer } = await import('../homebridge-ui/server.js');
  const { readJson } = await import('../src/storage.js');
  const dev = await fakeHomeKitDevice('thermostat');
  open.push(dev.stop);
  const api = makeApi();
  const paths = pluginPaths(api.user.storagePath());
  const ui = Object.create(UiServer.prototype);
  ui.paths = paths;
  const status = await ui.hkAdd({ hapId: dev.hapId, address: dev.address, port: dev.port, name: 'Living Door', pin: dev.pin });
  const id = status.added;
  assert.match(id, /^HK[0-9A-F]{12}$/);
  const view = status.devices.find((d) => d.id === id);
  assert.deepEqual([view.name, view.kind, view.hkOnly, view.parts.map((p) => p.key)], ['Living Door AC', 'ac', true, ['heat', 'auto']]);
  assert.equal(status.linked, false, 'no account involved');
  assert.ok(!JSON.stringify(status).includes(readJson(paths.local)[id].pairing.ltsk));
  // The platform, with no account and the cloud way chosen, still carries it on the home network.
  let clouds = 0;
  const platform = new SensiboEasyPlatform(makeLog(), { platform: 'SensiboEasy', mode: 'cloud', devices: [{ id, features: { heat: true } }] }, api,
    { createCloud: () => { clouds += 1; return new FakeCloud([]); }, watch: false, secondTryMs: 0, gatherMs: 10, retryMs: [50], findAddress: async () => null });
  await platform.start();
  open.push(() => platform.stop());
  const C = api.hap.Characteristic;
  const d = platform.devices.get(id);
  assert.equal(d.link.mode, 'local');
  await waitFor(() => d.link.reachable);
  const main = d.accessory.services.find((s) => s.subtype === 'main');
  assert.equal(main.getCharacteristic(C.Name).value, 'Living Door AC');
  assert.deepEqual(main.getCharacteristic(C.TargetHeaterCoolerState).props.validValues, [0, 1, 2], 'Heat ticked, so Auto, Heat and Cool');
  await main.getCharacteristic(C.Active).handleSetRequest(1);
  await waitFor(() => dev.wrote.length > 0);
  assert.equal(clouds, 0, 'Sensibo is never contacted');
  // Removing the link removes the device too.
  const after = await ui.localUnpair({ deviceId: id });
  assert.equal(after.devices.some((x) => x.id === id), false);
});

test('speed test: commands take turns between the home network and the cloud, and each is timed until Sensibo records it', async () => {
  const { SpeedTest, median } = await import('../src/speedTest.js');
  const { local } = await localLink('thermostat');
  const cloud = new FakeCloud([pods.air()]);
  // Sensibo's history: a command sent on the home network shows as Pending first, then Success.
  const history = [{ id: 'e0', status: 'Success' }];
  let clock = 0;
  cloud.recentAcStates = async () => history.slice().reverse();
  cloud.setAcState = async (id, acState) => { cloud.calls.push(['setAcState', id, acState]); history.push({ id: `c${history.length}`, status: 'Success' }); return { acState }; };
  const log = makeLog();
  let polls = 0;
  const speed = new SpeedTest(log, { now: () => clock, wait: async () => {
    clock += 1000;
    polls += 1;
    // A pending entry turns to Success at the second look.
    const last = history.at(-1);
    if (last.status === 'Pending') { last.looks = (last.looks ?? 0) + 1; if (last.looks > 1) { last.status = 'Success'; } }
  } });
  const write = local.client.write.bind(local.client);
  local.client.write = async (...a) => { const r = await write(...a); history.push({ id: `l${history.length}`, status: 'Pending' }); return r; };
  const link = new DeviceLink('AIR00001', { cloud, log, gatherMs: 10, retryMs: 0, mode: 'hybrid', speed: () => speed });
  link.apply(pods.air());
  link.setLocal(local);
  await link.setAc({ on: true, mode: 'cool' });
  assert.equal(link.lastRoute, 'home network', 'first turn: home network');
  await link.setAc({ targetTemperature: 22, temperatureUnit: 'C' });
  assert.equal(link.lastRoute, 'cloud', 'second turn: cloud, for comparison');
  assert.equal(cloud.calls.length, 1);
  await waitFor(() => speed.samples.local.length === 1 && speed.samples.cloud.length === 1);
  assert.equal(speed.report().local.n, 1);
  assert.ok(speed.samples.local[0] >= 2, 'a pending command counts only once Sensibo shows it done');
  assert.ok(log.lines.some(([, m]) => /home network: accepted in .* reached Sensibo in .* done in/.test(m)));
  assert.equal(speed.busy, false);
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([1, 2, 3, 4]), 2.5);
  // A command only the cloud carries is never part of the test.
  await link.setAc({ fanLevel: 'high' });
  assert.equal(speed.turn, 2);
});

test('readings: Sensibo\'s corrected figures while the cloud answers; the device\'s own, corrected the same way, when it is away', async () => {
  const { local } = await localLink('thermostat');
  const cloud = new FakeCloud([pods.air()]);
  const link = new DeviceLink('AIR00001', { cloud, log: makeLog(), gatherMs: 10, retryMs: 0, mode: 'hybrid' });
  const pod = { ...pods.air(), measurements: { temperature: 21.2, humidity: 53 }, sensorsCalibration: { temperature: -3.3, humidity: 12 } };
  link.apply(pod);
  link.setLocal(local);
  const raw = local.state.temperature;
  assert.equal(link.pod.measurements.temperature, 21.2, 'the cloud\'s corrected figure, as in the Sensibo app');
  assert.equal(link.pod.measurements.humidity, 53);
  link.missed(); link.missed(); link.missed();
  link.setLocal(null); link.setLocal(local);
  assert.equal(link.pod.measurements.temperature, Math.round((raw - 3.3) * 10) / 10, 'the device\'s reading with the same correction');
  // The same air, cooler by the correction, has a higher relative humidity (30° at 54% reads 66% at 26.5°).
  const sat = (t) => 6.112 * Math.exp((17.62 * t) / (243.12 + t));
  assert.equal(Math.round(54 * sat(30) / sat(26.5)), 66);
});

test('a command the cloud does not take goes on the home network instead (the speed test included)', async () => {
  const { dev, local } = await localLink('thermostat');
  const cloud = new FakeCloud([pods.air()]);
  cloud.setAcState = async () => { throw Object.assign(new Error('Sensibo did not answer (AbortError).'), { kind: 'away' }); };
  const log = makeLog();
  // The speed test sends this one through the cloud for comparison.
  const refused = [];
  const speed = { busy: false, before: async () => 'last', pick: () => 'cloud', now: () => Date.now(), follow: async () => {}, refuse: (r) => refused.push(r) };
  const link = new DeviceLink('AIR00001', { cloud, log, gatherMs: 10, retryMs: 0, mode: 'hybrid', speed: () => speed });
  link.apply(pods.air());
  link.setLocal(local);
  await link.setAc({ on: true, mode: 'cool' });
  assert.equal(link.ac.on, true);
  assert.equal(link.lastRoute, 'home network');
  assert.ok(dev.wrote.length > 0, 'the device itself took it');
  assert.ok(log.lines.some(([, m]) => /sent on the home network instead/.test(m)));
  assert.deepEqual(refused, ['cloud'], 'its turn was the cloud, which refused it: a refusal for the cloud, and no time for the home network');
});

test('speed test: a change from elsewhere at the same moment is not counted, a failure counts as a try, and the summary says how many were done', async () => {
  const { SpeedTest } = await import('../src/speedTest.js');
  const log = makeLog();
  let clock = 0;
  const speed = new SpeedTest(log, { now: () => clock, wait: async () => { clock += 1000; }, giveUpMs: 5000 });
  // Two new entries at the first look: someone used the remote too.
  const two = { recentAcStates: async () => [{ id: 'b', status: 'Success' }, { id: 'a', status: 'Success' }, { id: 'e0', status: 'Success' }] };
  speed.busy = true;
  assert.equal(await speed.follow({ cloud: two, id: 'X', name: 'AC', change: '22°', route: 'local', lastId: 'e0', t0: 0, acceptedAt: 0 }), null);
  assert.deepEqual([speed.tries.local, speed.report().local.failed, speed.samples.local.length, speed.excluded.local], [0, 0, 0, 1]);
  assert.ok(log.lines.some(([, m]) => /another change reached Sensibo at the same moment; this one is not counted/.test(m)));
  // Sensibo shows it failed: a try, not a time.
  const bad = { recentAcStates: async () => [{ id: 'f', status: 'Failed' }, { id: 'e0', status: 'Success' }] };
  await speed.follow({ cloud: bad, id: 'X', name: 'AC', change: '22°', route: 'local', lastId: 'e0', t0: clock, acceptedAt: clock });
  assert.deepEqual([speed.tries.local, speed.report().local.failedAt], [1, 1]);
  const ok = (id) => ({ recentAcStates: async () => [{ id, status: 'Success' }, { id: 'e0', status: 'Success' }] });
  await speed.follow({ cloud: ok('g'), id: 'X', name: 'AC', change: '21°', route: 'local', lastId: 'e0', t0: clock, acceptedAt: clock });
  await speed.follow({ cloud: ok('h'), id: 'X', name: 'AC', change: '20°', route: 'cloud', lastId: 'e0', t0: clock, acceptedAt: clock });
  // No final word from Sensibo in time: a try that timed out, said apart from a failure.
  const none = { recentAcStates: async () => [{ id: 'e0', status: 'Success' }] };
  await speed.follow({ cloud: none, id: 'X', name: 'AC', change: '19°', route: 'cloud', lastId: 'e0', t0: clock, acceptedAt: clock });
  assert.deepEqual(speed.report().local, { n: 1, median: 1, tries: 2, failed: 1, refused: 0, timedOut: 0, failedAt: 1, excluded: 1, giveUpS: 5 });
  assert.deepEqual([speed.report().cloud.tries, speed.report().cloud.timedOut], [2, 1]);
  assert.ok(log.lines.some(([, m]) => /home network 1\.0 s, 1 of 2 done \(1 failed at Sensibo\), cloud 1\.0 s, 1 of 2 done \(1 not confirmed in 5 s\)/.test(m)));
});

test('speed test: a way that never gets a command done shows 0 of n with the reason, not "no results"', async () => {
  const { SpeedTest } = await import('../src/speedTest.js');
  const log = makeLog();
  let clock = 0;
  const speed = new SpeedTest(log, { now: () => clock, wait: async () => { clock += 1000; } });
  const ok = (id) => ({ recentAcStates: async () => [{ id, status: 'Success' }, { id: 'e0', status: 'Success' }] });
  for (const id of ['a', 'b']) {
    await speed.follow({ cloud: ok(id), id: 'X', name: 'AC', change: '22°', route: 'local', lastId: 'e0', t0: clock, acceptedAt: clock });
    speed.refuse('cloud');
  }
  const r = speed.report();
  assert.deepEqual([r.local.n, r.local.tries, r.cloud.n, r.cloud.tries, r.cloud.refused, r.cloud.median], [2, 2, 0, 2, 2, null]);
  assert.equal(speed.busy, false);
  assert.ok(log.lines.some(([, m]) => /home network 1\.0 s, 2 of 2 done, cloud no successful time, 0 of 2 done \(2 refused\)/.test(m)));
  // The settings page shows the same: each way with its count, and why the cloud has none.
  const html = (await import('node:fs')).readFileSync(new URL('../homebridge-ui/public/index.html', import.meta.url), 'utf8');
  assert.ok(html.includes("speedNoTime: 'no successful time'") && html.includes("speedNoTime: 'لا يوجد زمن نجاح'"));
  assert.ok(html.includes("speedRefused: '{x} refused when sent'") && html.includes("speedRefused: 'رُفض {x} عند الإرسال'"));
});

test('a command taken on the home network while Sensibo shows the device offline says it may be carried out only once it is back', async () => {
  const { local } = await localLink('thermostat');
  const cloud = new FakeCloud([pods.air()]);
  const log = makeLog();
  const link = new DeviceLink('AIR00001', { cloud, log, gatherMs: 10, retryMs: 0, mode: 'hybrid' });
  link.apply({ ...pods.air(), connectionStatus: { isAlive: false } });
  link.setLocal(local);
  await link.setAc({ on: true, mode: 'cool' });
  assert.equal(link.lastRoute, 'home network');
  assert.ok(log.lines.some(([, m]) => /sent: .*home network; Sensibo's cloud shows the device offline, so it may carry this out only once it is back online/.test(m)));
  link.apply({ ...pods.air(), connectionStatus: { isAlive: true } });
  await link.setAc({ targetTemperature: 21, temperatureUnit: 'C' });
  assert.ok(!log.lines.at(-1)[1].includes('offline'));
});

test('with the home\'s internet down Sensibo cannot be read: a command on the home network says it is not confirmed', async () => {
  const { local } = await localLink('thermostat');
  const log = makeLog();
  const link = new DeviceLink('AIR00001', { cloud: new FakeCloud([pods.air()]), log, gatherMs: 10, retryMs: 0, mode: 'hybrid' });
  link.apply(pods.air()); // the last report still says online
  link.setLocal(local);
  link.missed(); link.missed(); link.missed();
  assert.equal(link.away, 'unknown');
  await link.setAc({ on: true, mode: 'cool' });
  assert.ok(log.lines.some(([, m]) => /sent: .*home network; Sensibo cannot be reached to confirm the device is online, so it may carry this out only once the internet is back/.test(m)));
  assert.equal(link.unconfirmedView.change, 'on, cool');
});

test('22° then 24° while the device is away: Home keeps 24°, an old report never steps it back, and Sensibo\'s report is checked', async () => {
  const off = { isAlive: false };
  const on = { isAlive: true };
  const run = async (reports) => {
    const { local } = await localLink('thermostat');
    const log = makeLog();
    const link = new DeviceLink('AIR00001', { cloud: new FakeCloud([pods.air()]), log, gatherMs: 10, retryMs: 0, mode: 'hybrid', confirmMs: 60_000 });
    link.name = 'Hall AC';
    const base = { ...pods.air(), acState: { ...pods.air().acState, on: true, mode: 'cool', targetTemperature: 20, temperatureUnit: 'C' } };
    link.apply({ ...base, connectionStatus: off });
    link.setLocal(local);
    await link.setAc({ on: true, mode: 'cool' }); // the device itself is running
    await link.setAc({ targetTemperature: 22, temperatureUnit: 'C' });
    await link.setAc({ targetTemperature: 24, temperatureUnit: 'C' });
    assert.equal(link.ac.targetTemperature, 24);
    assert.equal(link.unconfirmedView.change, 'on, cool, 24°', 'only the newest value waits: 22° was replaced by 24°');
    // The internet is back, well after the commands.
    const later = Date.now() + 30_000;
    for (const [i, t] of reports.entries()) {
      link.apply({ ...base, acState: { ...base.acState, targetTemperature: t }, connectionStatus: on }, later + i * 1000);
      assert.equal(link.ac.targetTemperature, 24, `after Sensibo reports ${t}°, Home still shows 24°: the device itself says 24°`);
    }
    return { link, log };
  };
  // Sensibo reports 22° first: not said yet (it may be the old state), then 24°: confirmed.
  let { link, log } = await run([22, 24]);
  assert.equal(link.unconfirmed, null);
  assert.ok(log.lines.some(([, m]) => /\[Hall AC\] Sensibo now reports on, cool, 24°, as the device took it on the home network at \d\d:\d\d while it was away/.test(m)));
  // 24° comes first: confirmed at once, and the late 22° neither steps Home back nor raises a warning.
  ({ link, log } = await run([24, 22]));
  assert.equal(link.unconfirmed, null);
  assert.ok(!log.lines.some(([, m]) => /Sensibo reports .* not 24°/.test(m)));
});

test('if Sensibo still reports something else a while after the device is back, the log says both values once', async () => {
  const { local } = await localLink('thermostat');
  const log = makeLog();
  const link = new DeviceLink('AIR00001', { cloud: new FakeCloud([pods.air()]), log, gatherMs: 10, retryMs: 0, mode: 'hybrid', confirmMs: 60 });
  const base = { ...pods.air(), acState: { ...pods.air().acState, on: true, mode: 'cool', targetTemperature: 20, temperatureUnit: 'C' } };
  link.apply({ ...base, connectionStatus: { isAlive: false } });
  link.setLocal(local);
  await link.setAc({ targetTemperature: 24, temperatureUnit: 'C' });
  link.apply({ ...base, acState: { ...base.acState, targetTemperature: 22 }, connectionStatus: { isAlive: true } });
  assert.ok(link.unconfirmed, 'not said at the first report');
  await waitFor(() => link.unconfirmed === null, 2000);
  const warns = log.lines.filter(([l, m]) => l === 'warn' && /Sensibo reports 22°, not 24° that the device took on the home network/.test(m));
  assert.equal(warns.length, 1);
  // A Fahrenheit remote's report is compared in Celsius: 75 °F is 24 °C.
  const link2 = new DeviceLink('AIR00001', { cloud: new FakeCloud([pods.air()]), log, gatherMs: 10, retryMs: 0, mode: 'hybrid', confirmMs: 60_000 });
  link2.apply({ ...base, connectionStatus: { isAlive: false } });
  link2.setLocal(local);
  await link2.setAc({ targetTemperature: 24, temperatureUnit: 'C' });
  link2.apply({ ...base, acState: { ...base.acState, targetTemperature: 75, temperatureUnit: 'F' }, connectionStatus: { isAlive: true } });
  assert.equal(link2.unconfirmed, null);
  // Half a degree away is not the same setting on a remote that takes half degrees.
  const link3 = new DeviceLink('AIR00001', { cloud: new FakeCloud([pods.air()]), log, gatherMs: 10, retryMs: 0, mode: 'hybrid', confirmMs: 60_000 });
  link3.apply({ ...base, connectionStatus: { isAlive: false } });
  link3.setLocal(local);
  await link3.setAc({ targetTemperature: 24, temperatureUnit: 'C' });
  link3.apply({ ...base, acState: { ...base.acState, targetTemperature: 23.5 }, connectionStatus: { isAlive: true } });
  assert.ok(link3.unconfirmed, '23.5° is not 24°');
  link3.apply({ ...base, acState: { ...base.acState, targetTemperature: 76, temperatureUnit: 'F' }, connectionStatus: { isAlive: true } });
  assert.ok(link3.unconfirmed, '76 °F is not 24 °C');
});

test('a change sent normally after the device is back replaces the one still waiting for Sensibo', async () => {
  const { local } = await localLink('thermostat');
  const link = new DeviceLink('AIR00001', { cloud: new FakeCloud([pods.air()]), log: makeLog(), gatherMs: 10, retryMs: 0, mode: 'hybrid', confirmMs: 60_000 });
  const base = { ...pods.air(), acState: { ...pods.air().acState, on: true, mode: 'cool', targetTemperature: 20, temperatureUnit: 'C' } };
  link.apply({ ...base, connectionStatus: { isAlive: false } });
  link.setLocal(local);
  await link.setAc({ targetTemperature: 24, temperatureUnit: 'C' });
  link.apply({ ...base, connectionStatus: { isAlive: true } });
  assert.ok(link.unconfirmed);
  await link.setAc({ targetTemperature: 23, temperatureUnit: 'C' });
  assert.equal(link.unconfirmed, null);
});

test('when Sensibo\'s cloud stops and starts reaching a device, the log says so once each way', async () => {
  const { local } = await localLink('thermostat');
  const log = makeLog();
  const link = new DeviceLink('AIR00001', { cloud: new FakeCloud([pods.air()]), log, gatherMs: 10, retryMs: 0, mode: 'hybrid' });
  link.name = 'Hall AC';
  link.setLocal(local);
  link.apply(pods.air());
  link.apply({ ...pods.air(), connectionStatus: { isAlive: false } });
  link.apply({ ...pods.air(), connectionStatus: { isAlive: false } });
  link.apply({ ...pods.air(), connectionStatus: { isAlive: true } });
  const said = log.lines.map(([, m]) => m).filter((m) => /Sensibo's cloud (shows the device offline|reaches the device again)/.test(m));
  assert.equal(said.length, 2);
  assert.match(said[0], /\[Hall AC\] Sensibo's cloud shows the device offline.*still go on the home network.*No Response until then/);
  assert.match(said[1], /reaches the device again/);
  assert.equal(link.ok('cloud'), true);
});

test('the device can be asked what it does now, without waiting for it to say', async () => {
  const { dev, local } = await localLink('heaterCooler');
  assert.equal(local.state.on, false);
  // The unit changes and says nothing (the notice is lost on the way).
  dev.main.getCharacteristic(dev.C.Active).value = 1;
  dev.main.getCharacteristic(dev.C.CoolingThresholdTemperature).value = 21;
  await new Promise((r) => { setTimeout(r, 80); });
  assert.equal(local.state.on, false, 'not known yet');
  const now = await local.read();
  assert.equal(now.on, true);
  assert.equal(now.targetTemperature, 21);
  assert.equal(local.state.on, true, 'and kept as the state');
  // A device that no longer answers: told as such, not answered from memory.
  local.ready = false;
  await assert.rejects(local.read(), /not answering/);
});
