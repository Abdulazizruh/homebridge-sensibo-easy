import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DeviceLink } from '../src/deviceLink.js';
import { SensiboEasyPlatform } from '../src/platform.js';
import { SensiboStream } from '../src/sensiboStream.js';
import { pluginPaths, writeJson } from '../src/storage.js';
import { EventEmitter } from 'node:events';
import { FakeCloud, makeApi, makeLog, pods, waitFor } from './support.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function thermostat(list) {
  const api = makeApi();
  writeJson(pluginPaths(api.user.storagePath()).account, { apiKey: 'KEY-123456789' });
  const cloud = new FakeCloud(list);
  const platform = new SensiboEasyPlatform(makeLog(), { platform: 'SensiboEasy', mode: 'cloud', look: 'thermostat', devices: list.map((p) => ({ id: p.id })) }, api,
    { createCloud: () => cloud, watch: false, secondTryMs: 0, gatherMs: 10, pollMs: 3_600_000 });
  return { api, cloud, platform };
}

test('thermostat look: choosing the mode it was last in switches it on, and Heat never goes out with power off', async () => {
  const t = thermostat([pods.air()]);
  await t.platform.start();
  const C = t.api.hap.Characteristic;
  const main = t.platform.devices.get('AIR00001').accessory.services.find((s) => s.subtype === 'main');
  await main.getCharacteristic(C.TargetHeatingCoolingState).handleSetRequest(2);
  assert.deepEqual([t.cloud.calls[0][2].on, t.cloud.calls[0][2].mode], [true, 'cool']);
  await main.getCharacteristic(C.TargetHeatingCoolingState).handleSetRequest(0);
  await main.getCharacteristic(C.TargetHeatingCoolingState).handleSetRequest(1);
  assert.deepEqual([t.cloud.calls.at(-1)[2].on, t.cloud.calls.at(-1)[2].mode], [true, 'heat']);
  t.platform.stop();
});

test('two commands in a row: the second waits for the first, and the newest decides what is shown', async () => {
  const cloud = new FakeCloud([pods.air()]);
  const order = [];
  cloud.setAcState = async (id, acState) => {
    order.push(`start ${acState.targetTemperature}`);
    await sleep(acState.targetTemperature === 20 ? 80 : 5);
    order.push(`end ${acState.targetTemperature}`);
    return { acState };
  };
  const link = new DeviceLink('AIR00001', { cloud, log: makeLog(), gatherMs: 5, retryMs: 0 });
  link.apply(pods.air());
  const first = link.setAc({ targetTemperature: 20 });
  await sleep(20);
  const second = link.setAc({ targetTemperature: 25 });
  await Promise.all([first, second]);
  assert.deepEqual(order, ['start 20', 'end 20', 'start 25', 'end 25']);
  assert.equal(link.ac.targetTemperature, 25);
  // An account read that arrives in the middle does not put the old value back either.
  const third = link.setAc({ targetTemperature: 20 });
  link.apply({ ...pods.air(), acState: { ...pods.air().acState, targetTemperature: 25 } });
  assert.equal(link.ac.targetTemperature, 20);
  await third;
});

test('a change from the remote while a Home app command travels: the command holds, then the remote\'s value shows', async () => {
  const cloud = new FakeCloud([pods.air()]);
  const link = new DeviceLink('AIR00001', { cloud, log: makeLog(), gatherMs: 10, retryMs: 0 });
  const base = { ...pods.air(), acState: { ...pods.air().acState, on: true, mode: 'cool', targetTemperature: 22, temperatureUnit: 'C' } };
  link.apply(base);
  const sent = link.setAc({ targetTemperature: 25, temperatureUnit: 'C' });
  // Someone presses the remote: Sensibo reports 21° before the command is through.
  link.apply({ ...base, acState: { ...base.acState, targetTemperature: 21 } });
  assert.equal(link.ac.targetTemperature, 25, 'the Home app does not jump while its own command travels');
  await sent;
  link.apply({ ...base, acState: { ...base.acState, targetTemperature: 21 } });
  assert.equal(link.ac.targetTemperature, 25, 'nor in the few seconds after Sensibo took it');
  link.apply({ ...base, acState: { ...base.acState, targetTemperature: 21 } }, Date.now() + 5_000);
  assert.equal(link.ac.targetTemperature, 21, 'then the newest report shows: the remote\'s value');
});

test('a refused command: what is shown goes back to the truth, and a later success still lands', async () => {
  const cloud = new FakeCloud([pods.air()]);
  const link = new DeviceLink('AIR00001', { cloud, log: makeLog(), gatherMs: 5, retryMs: 0 });
  link.apply(pods.air());
  const real = cloud.setAcState.bind(cloud);
  cloud.setAcState = async () => { throw new Error('refused'); };
  await assert.rejects(link.setAc({ on: true }));
  assert.equal(link.ac.on, false, 'not shown as on after the refusal');
  cloud.setAcState = real;
  await link.setAc({ on: true, targetTemperature: 21 });
  assert.deepEqual([link.ac.on, link.ac.targetTemperature], [true, 21]);
});

test('local first with the cloud down: basics answer, cloud-only values show No Response instead of an old figure', async () => {
  const link = new DeviceLink('AIRQ0001', { cloud: new FakeCloud([]), log: makeLog(), mode: 'hybrid' });
  link.apply(pods.airPro());
  link.local = { ready: true, state: { on: false, temperature: 23 }, on() {}, removeAllListeners() {} };
  link.missed(); link.missed(); link.missed();
  assert.equal(link.ok('basic'), true);
  assert.equal(link.ok('cloud'), false);
  link.local = null;
  assert.equal(link.ok('basic'), false);
  const cloudOnly = new DeviceLink('X', { cloud: new FakeCloud([]), log: makeLog(), mode: 'cloud' });
  cloudOnly.apply(pods.airPro());
  assert.equal(cloudOnly.ok('cloud'), true);
});

/** A fetch whose answer is an event stream the test writes to. */
function streamFetch() {
  const state = { opens: 0, headers: null, push: null, end: null };
  const enc = new TextEncoder();
  state.fetch = async (url, init) => {
    state.opens += 1;
    state.headers = init.headers;
    state.url = url;
    const body = new ReadableStream({
      start(ctrl) {
        state.push = (text) => ctrl.enqueue(enc.encode(text));
        state.end = () => ctrl.close();
        init.signal.addEventListener('abort', () => { try { ctrl.error(new Error('aborted')); } catch { /* closed */ } });
      },
    });
    return { status: 200, ok: true, body, headers: new Map() };
  };
  return state;
}

test('the event stream: key in a header, events parsed across pieces, heartbeats ignored, reopened when asked', async () => {
  const net = streamFetch();
  const stream = new SensiboStream('KEY-STREAM-1', { fetch: net.fetch, firstWaitMs: 10, random: () => 0.5 });
  const seen = [];
  for (const name of ['hello', 'measurements', 'changed', 'up', 'down']) {
    stream.on(name, (e) => seen.push([name, e]));
  }
  stream.start();
  await waitFor(() => net.push);
  assert.equal(net.headers['X-Api-Key'], 'KEY-STREAM-1');
  assert.ok(net.url.endsWith('/stream') && !net.url.includes('KEY'));
  net.push('event: hello\ndata: {"version":1,"heartbeatSeconds":120,"pods":["A"]}\n\n: keep-alive\n\nevent: measu');
  net.push('rements\r\ndata: {"id":"A","measurements":{"temperature":25.1}}\r\n\r\nevent: changed\ndata: {"id":"A","fields":["acState"]}\n\n');
  await waitFor(() => seen.length >= 4);
  assert.deepEqual(seen.map((s) => s[0]), ['up', 'hello', 'measurements', 'changed']);
  assert.equal(seen[2][1].measurements.temperature, 25.1);
  assert.equal(stream.up, true);
  net.push('event: resync\ndata: {}\n\n');
  await waitFor(() => net.opens === 2);
  assert.ok(seen.some((s) => s[0] === 'down'));
  stream.stop();
});

test('with the stream open the platform reads rarely, shows changes at once, and goes back to every minute when it drops', async () => {
  const api = makeApi();
  writeJson(pluginPaths(api.user.storagePath()).account, { apiKey: 'KEY-123456789' });
  const cloud = new FakeCloud([pods.air()]);
  let reads = 0;
  const pods0 = cloud.pods.bind(cloud);
  cloud.pods = async () => { reads += 1; return pods0(); };
  cloud.pod = async (id) => ({ ...cloud.list.find((p) => p.id === id) });
  const stream = Object.assign(new EventEmitter(), { up: false, start() { return this; }, stop() {} });
  const platform = new SensiboEasyPlatform(makeLog(), { platform: 'SensiboEasy', mode: 'cloud', devices: [{ id: 'AIR00001' }] }, api,
    { createCloud: () => cloud, createStream: () => stream, watch: false, secondTryMs: 0, gatherMs: 10, pollMs: 15, slowPollMs: 3_600_000 });
  await platform.start();
  const link = platform.devices.get('AIR00001').link;
  stream.up = true;
  stream.emit('hello', {});
  await sleep(30);
  const afterHello = reads;
  await sleep(120);
  assert.equal(reads, afterHello, 'no reading every tick while the stream is open');
  stream.emit('measurements', { id: 'AIR00001', measurements: { temperature: 27.3 } });
  assert.equal(link.pod.measurements.temperature, 27.3);
  stream.emit('measurements', { id: 'MS000001', podId: 'AIR00001', measurements: { motion: true } });
  assert.equal(link.pod.motionSensors[0].measurements.motion, true);
  cloud.list[0].acState.on = true;
  stream.emit('changed', { id: 'AIR00001', fields: ['acState'] });
  await waitFor(() => link.ac.on === true);
  stream.up = false;
  stream.emit('down');
  await waitFor(() => reads > afterHello + 2);
  platform.stop();
});

test('history for Eve: an entry at most every ten minutes, kept in the plugin\'s own folder, and the service survives a rebuild', async () => {
  const fs = await import('node:fs');
  const api = makeApi();
  const paths = pluginPaths(api.user.storagePath());
  writeJson(paths.account, { apiKey: 'KEY-123456789' });
  const cloud = new FakeCloud([pods.airPro()]);
  const platform = new SensiboEasyPlatform(makeLog(), { platform: 'SensiboEasy', mode: 'cloud', devices: [{ id: 'AIRQ0001', features: { history: true } }] }, api,
    { createCloud: () => cloud, watch: false, secondTryMs: 0, gatherMs: 10, pollMs: 3_600_000 });
  await platform.start();
  const d = platform.devices.get('AIRQ0001');
  const HISTORY = 'E863F007-079E-48FF-8F27-9C2605A29F52';
  assert.equal(d.accessory.services.filter((s) => s.UUID === HISTORY).length, 1);
  const h = d.handler.history;
  assert.equal(h.kind, 'room', 'a device with CO2 logs it too');
  const t0 = Date.now() + 3_600_000;
  assert.equal(h.add({ temperature: 23, humidity: 40, co2: 600 }, t0), true);
  assert.equal(h.add({ temperature: 24 }, t0 + 60_000), false, 'not more often than every ten minutes');
  assert.equal(h.add({ temperature: 24 }, t0 + 10 * 60_000), true);
  platform.config = { ...platform.config, devices: [{ id: 'AIRQ0001', name: 'Office', features: { history: true, dry: false } }] };
  await platform.reload();
  assert.equal(d.accessory.services.filter((s) => s.UUID === HISTORY).length, 1);
  await waitFor(() => fs.existsSync(`${paths.history}/AIRQ0001.json`));
  platform.config = { ...platform.config, devices: [{ id: 'AIRQ0001' }] };
  await platform.reload();
  assert.equal(d.accessory.services.filter((s) => s.UUID === HISTORY).length, 0, 'unticked: the history service leaves');
  platform.stop();
});

test('settings kept at Sensibo: only what changed is sent, each answer is reported, and the timer uses its own address', async () => {
  const { UiServer } = await import('../homebridge-ui/server.js');
  const { SensiboCloud } = await import('../src/sensiboCloud.js');
  const api = makeApi();
  const paths = pluginPaths(api.user.storagePath());
  writeJson(paths.account, { apiKey: 'KEY-123456789' });
  const air = { ...pods.air(), sensorsCalibration: { temperature: 0, humidity: 0 },
    smartMode: { enabled: true, type: 'temperature', lowTemperatureThreshold: 21, lowTemperatureState: { on: false }, highTemperatureThreshold: 26, highTemperatureState: { on: true, mode: 'cool' } } };
  const pure0 = { ...pods.pure(), pureBoostConfig: { enabled: true, sensitivity: 'N' } };
  writeJson(paths.devices, { at: 1, pods: { AIR00001: air, PURE0001: pure0 } });
  const sent = [];
  const fetch = async (url, init) => {
    sent.push([init.method, String(url).replace(/^https:\/\/home\.sensibo\.com\/api/, ''), init.body ? JSON.parse(init.body) : null]);
    const refused = String(url).includes('/calibration') && JSON.parse(init.body).humidity !== undefined;
    return { status: refused ? 400 : 200, ok: !refused, headers: new Map(), json: async () => (refused ? { status: 'error', reason: 'no' } : { status: 'success', result: [air, pure0] }) };
  };
  const ui = Object.create(UiServer.prototype);
  ui.paths = paths;
  ui.makeCloud = (key) => new SensiboCloud(key, { fetch });
  const out = await ui.deviceApply({ deviceId: 'AIR00001', settings: { calTemp: '-1.5', calHum: '3', low: '22', high: '26' } });
  assert.deepEqual(out.applied, { calTemp: true, calHum: false, react: true });
  assert.deepEqual(sent[0], ['POST', '/v2/pods/AIR00001/calibration/', { temperature: -1.5 }]);
  assert.equal(sent[2][2].lowTemperatureThreshold, 22);
  assert.deepEqual(sent[2][2].highTemperatureState, { on: true, mode: 'cool' }, 'what Climate React does at each limit is kept');
  sent.length = 0;
  const same = await ui.deviceApply({ deviceId: 'AIR00001', settings: { calTemp: '0', calHum: '0', low: '21', high: '26' } });
  assert.deepEqual(same.applied, {});
  assert.equal(sent.filter((s) => s[0] !== 'GET').length, 0);
  await assert.rejects(ui.deviceApply({ deviceId: 'AIR00001', settings: { low: '27', high: '26' } }), (e) => e.message === 'reactOrder');
  const pure = await ui.deviceApply({ deviceId: 'PURE0001', settings: { sensitive: true } });
  assert.deepEqual(pure.applied, { boost: true });
  sent.length = 0;
  const cloud = new SensiboCloud('KEY-123456789', { fetch });
  await cloud.setTimer('AIR00001', 30, { on: true });
  await cloud.clearTimer('AIR00001');
  assert.deepEqual(sent.map((s) => `${s[0]} ${s[1]}`), ['PUT /v1/pods/AIR00001/timer/', 'DELETE /v1/pods/AIR00001/timer/']);
});

test('a reading that arrives while a command travels does not confirm it: a refusal still goes back to the truth', async () => {
  const cloud = new FakeCloud([pods.air()]);
  const link = new DeviceLink('AIR00001', { cloud, log: makeLog(), gatherMs: 5, retryMs: 0 });
  link.apply(pods.air());
  let refuse;
  cloud.setAcState = () => new Promise((_, reject) => { refuse = () => reject(new Error('refused')); });
  const asked = link.setAc({ on: true });
  await waitFor(() => refuse);
  link.measured((pod) => ({ ...pod, measurements: { ...pod.measurements, temperature: 27.3 } }));
  assert.equal(link.pod.measurements.temperature, 27.3);
  assert.equal(link.ac.on, true, 'still shown as asked while the command travels');
  refuse();
  await assert.rejects(asked);
  assert.equal(link.ac.on, false, 'back to off: the reading did not make the wish true');
  assert.equal(link.sure.on, false);
});

test('unlinking the account stops the cloud at once: no stream, no client, no key left in memory', async () => {
  const api = makeApi();
  const paths = pluginPaths(api.user.storagePath());
  writeJson(paths.account, { apiKey: 'KEY-123456789' });
  const cloud = new FakeCloud([pods.air()]);
  let reads = 0;
  const pods0 = cloud.pods.bind(cloud);
  cloud.pods = async () => { reads += 1; return pods0(); };
  let stopped = 0;
  const stream = Object.assign(new EventEmitter(), { up: true, start() { return this; }, stop() { stopped += 1; } });
  const platform = new SensiboEasyPlatform(makeLog(), { platform: 'SensiboEasy', mode: 'cloud', devices: [{ id: 'AIR00001' }] }, api,
    { createCloud: () => cloud, createStream: () => stream, watch: false, secondTryMs: 0, gatherMs: 10, pollMs: 3_600_000 });
  await platform.start();
  const link = platform.devices.get('AIR00001').link;
  writeJson(paths.account, {});
  await platform.reload();
  const before = reads;
  assert.equal(stopped, 1);
  assert.deepEqual([platform.stream, platform.cloud, platform.key, link.cloud], [null, null, null, null]);
  await platform.poll();
  stream.emit('hello', {});
  await sleep(20);
  assert.equal(reads, before, 'nothing is read after the account was unlinked');
  platform.stop();
});

test('the log as in the Samsung plugin: timed commands, how long a device was away, and a daily account', async () => {
  const { DeviceStats, span } = await import('../src/stats.js');
  assert.equal(span(7000), '7s');
  assert.equal(span(221000), '3m 41s');
  assert.equal(span(34920000), '9h 42m');
  const s = new DeviceStats();
  assert.equal(s.summary(), 'last 24 hours: no connection losses.');
  s.command(0.6); s.command(1.0); s.command(2.6); s.gap(33000); s.gap(221000); s.homeDrops = 2;
  assert.equal(s.summary(), 'last 24 hours: 2 connection losses, longest gap 3m 41s; home-network link renewed 2 times; commands answered: 3, on average in 1.4 s, the slowest 2.6 s (1 took 2 s or more).');
  const log = makeLog();
  const link = new DeviceLink('AIR00001', { cloud: new FakeCloud([pods.air()]), log, gatherMs: 5, retryMs: 0 });
  link.name = 'Majlis AC';
  link.apply(pods.air());
  await link.setAc({ targetTemperature: 22, temperatureUnit: 'C' });
  assert.match(log.lines.at(-1)[1], /^\[Majlis AC\] sent: 22° \(\d+\.\d s, cloud\)\.$/);
  assert.equal(link.stats.times.length, 1);
});

test('a command neither way carried for a passing reason is tried once more; a newer command, a change at the device or a stop drops that try', async () => {
  const away = () => Object.assign(new Error('Sensibo did not answer (test).'), { kind: 'away' });
  const make = () => {
    const cloud = new FakeCloud([pods.air()]);
    const log = makeLog();
    const link = new DeviceLink('AIR00001', { cloud, log, gatherMs: 5, retryMs: 120 });
    link.name = 'Majlis AC';
    link.apply(pods.air());
    const real = cloud.setAcState.bind(cloud);
    let fails = 0;
    cloud.setAcState = async (...a) => {
      if (fails > 0) {
        fails -= 1;
        throw away();
      }
      return real(...a);
    };
    const said = (re) => log.lines.filter(([, m]) => re.test(m)).map(([, m]) => m);
    return { cloud, link, said, fail: (n) => { fails = n; } };
  };
  const pause = (ms) => new Promise((r) => { setTimeout(r, ms); });
  const was = pods.air().acState.on;

  // Done at the second try: shown as asked while it waits, one line for each step, counted for the day.
  let t = make();
  t.fail(1);
  let done = false;
  const first = t.link.setAc({ on: !was }).then(() => { done = true; });
  await pause(60);
  assert.equal(done, false, 'still open');
  assert.equal(t.link.ac.on, !was, 'shown as asked until the second try');
  assert.match(t.said(/not done yet/)[0], /not done yet \(Sensibo did not answer \(test\)\)\. Trying once more in 0\.12 s; the tile stays as asked until then\./);
  // A reading from the account in the meantime, saying what it said before, changes nothing.
  t.link.apply(pods.air());
  assert.equal(t.link.ac.on, !was);
  await first;
  assert.equal(t.cloud.list[0].acState.on, !was);
  assert.match(t.said(/sent: /)[0], /cloud; at the second try, 0 s after it was asked\)/);
  assert.match(t.link.stats.summary(), /commands answered: 1, .* 1 of them at the second try/);
  assert.equal(t.link.stats.failed, 0);

  // Not done at the second try either: refused then, once, and what is shown goes back.
  t = make();
  t.fail(2);
  await assert.rejects(t.link.setAc({ on: !was }), (err) => err.second === true && /did not answer/.test(err.message));
  assert.equal(t.link.ac.on, was);
  assert.equal(t.said(/not done yet/).length, 1);
  assert.equal(t.link.stats.failed, 1);

  // A reason that does not pass by itself (a refusal, a wrong key): told at once, as before.
  t = make();
  t.cloud.setAcState = async () => { throw Object.assign(new Error('The device did not take the command.'), { kind: 'refused' }); };
  const at = Date.now();
  await assert.rejects(t.link.setAc({ on: !was }), (err) => err.second === false);
  assert.ok(Date.now() - at < 100);
  assert.equal(t.said(/not done yet/).length, 0);

  // A newer command while it waits: the old one is dropped and only the new one is sent.
  t = make();
  t.fail(1);
  const old = t.link.setAc({ on: !was });
  await pause(40);
  const calls = t.cloud.calls.length;
  await t.link.setAc({ targetTemperature: 25 });
  await old; // closed quietly: the newer command decides
  await pause(150);
  assert.match(t.said(/second try was dropped/)[0], /the second try was dropped: a newer command came\./);
  assert.equal(t.cloud.calls.length, calls + 1, 'one command only: the newer one');
  assert.equal(t.cloud.list[0].acState.on, was, 'the dropped change was never sent');
  assert.equal(t.cloud.list[0].acState.targetTemperature, 25);

  // Someone changes the unit meanwhile (the remote, Sensibo's app): what they did stands, nothing is sent.
  t = make();
  t.fail(1);
  const mine = t.link.setAc({ on: !was });
  await pause(40);
  const before = t.cloud.calls.length;
  t.link.apply({ ...pods.air(), acState: { ...pods.air().acState, mode: 'heat' } });
  await mine;
  await pause(150);
  assert.match(t.said(/second try was dropped/)[0], /the device reported a change meanwhile/);
  assert.equal(t.cloud.calls.length, before);
  assert.equal(t.link.ac.mode, 'heat');
  assert.equal(t.link.ac.on, was);

  // The plugin stops while it waits: dropped, and the log says so.
  t = make();
  t.fail(1);
  const last = t.link.setAc({ on: !was });
  await pause(40);
  t.link.stop();
  await last;
  await pause(150);
  assert.match(t.said(/second try was dropped/)[0], /the plugin stopped/);
  assert.equal(t.cloud.list[0].acState.on, was);
});

test('before a second try the device is asked what it did: done already, nothing is sent again; cannot be asked, nothing is sent either', async () => {
  const pause = (ms) => new Promise((r) => { setTimeout(r, ms); });
  const make = () => {
    const cloud = new FakeCloud([pods.air()]);
    const log = makeLog();
    const link = new DeviceLink('AIR00001', { cloud, log, gatherMs: 5, retryMs: 100 });
    link.name = 'Majlis AC';
    link.apply(pods.air());
    const said = (re) => log.lines.filter(([, m]) => re.test(m)).map(([, m]) => m);
    return { cloud, link, said };
  };
  const was = pods.air().acState.on;

  // The unit took the command and only the answer was lost; no report of it comes in time. A remote with one
  // power button would be turned back by a second "off": so the state is read first, and nothing is sent.
  let t = make();
  const real = t.cloud.setAcState.bind(t.cloud);
  let lose = true;
  t.cloud.setAcState = async (...a) => {
    const out = await real(...a);
    if (lose) {
      lose = false;
      throw Object.assign(new Error('Sensibo did not answer (test).'), { kind: 'away' });
    }
    return out;
  };
  await t.link.setAc({ on: !was });
  assert.equal(t.cloud.calls.filter(([name]) => name === 'setAcState').length, 1, 'sent once only');
  assert.equal(t.cloud.list[0].acState.on, !was);
  assert.equal(t.link.ac.on, !was);
  assert.match(t.said(/first try/)[0], /the device did carry it out at the first try; only its answer was lost\. Nothing was sent again\./);
  assert.equal(t.said(/sent: /).length, 0);
  assert.equal(t.link.stats.failed, 0);

  // Not carried out: the reading says so, and the second try is sent as before.
  t = make();
  const real2 = t.cloud.setAcState.bind(t.cloud);
  let fails = 1;
  t.cloud.setAcState = async (...a) => {
    if (fails > 0) {
      fails -= 1;
      throw Object.assign(new Error('Sensibo did not answer (test).'), { kind: 'away' });
    }
    return real2(...a);
  };
  await t.link.setAc({ on: !was });
  assert.match(t.said(/sent: /)[0], /at the second try/);
  assert.equal(t.cloud.list[0].acState.on, !was);

  // The device cannot be asked at all: nothing is sent again, the command is told as not done, the tile goes back.
  t = make();
  t.cloud.setAcState = async () => { throw Object.assign(new Error('Sensibo did not answer (test).'), { kind: 'away' }); };
  const run = t.link.setAc({ on: !was });
  await pause(40);
  t.cloud.fail = 'away'; // the reading fails too
  let sends = 0;
  t.cloud.setAcState = async () => { sends += 1; throw new Error('must not be sent'); };
  await assert.rejects(run, (err) => err.unasked === true && /could not be asked what it did with the first try/.test(err.message));
  assert.equal(sends, 0);
  assert.equal(t.link.ac.on, was);
  assert.equal(t.link.stats.failed, 1);

  // Sensibo shows the device offline: what it shows is the past, so it does not count as an answer.
  t = make();
  t.cloud.setAcState = async () => { throw Object.assign(new Error('Sensibo did not answer (test).'), { kind: 'away' }); };
  const run2 = t.link.setAc({ on: !was });
  await pause(40);
  t.cloud.list[0].connectionStatus = { isAlive: false };
  await assert.rejects(run2, (err) => err.unasked === true);

  // On the home network the device itself is asked: it says the command was carried out.
  t = make();
  const { EventEmitter } = await import('node:events');
  const local = Object.assign(new EventEmitter(), {
    ready: true, state: { on: was }, sets: 0, reads: 0,
    canDo: () => true,
    async set() { this.sets += 1; throw new Error('The accessory is not reachable (timeout).'); },
    async read() { this.reads += 1; this.state = { on: !was }; return this.state; },
  });
  const cloud3 = new FakeCloud([pods.air()]);
  cloud3.setAcState = async () => { throw Object.assign(new Error('Sensibo did not answer (test).'), { kind: 'away' }); };
  const log3 = makeLog();
  const link3 = new DeviceLink('AIR00001', { cloud: cloud3, log: log3, gatherMs: 5, retryMs: 100, mode: 'hybrid' });
  link3.setLocal?.(local);
  if (!link3.local) {
    link3.local = local;
  }
  link3.apply(pods.air());
  await link3.setAc({ on: !was });
  assert.equal(local.sets, 2, 'the first try went both ways and back to the home network; no second try was sent');
  assert.equal(local.reads, 1);
  assert.ok(log3.lines.some(([, m]) => /carry it out at the first try/.test(m)));
});
