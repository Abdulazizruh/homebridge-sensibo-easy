import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { deviceView } from '../homebridge-ui/server.js';
import { buildReport } from '../src/diagnostics.js';
import { pluginPaths, wipePluginData, writeJson } from '../src/storage.js';
import { pods, root, tmpDir } from './support.js';

const page = fs.readFileSync(path.join(root, 'homebridge-ui/public/index.html'), 'utf8');

test('the settings page has every text in both languages, and a label for every part', () => {
  const T = new Function(`${/const T = (\{[\s\S]*?\n  \});/.exec(page)[1].replace(/^/, 'return ')}`)();
  assert.deepEqual(Object.keys(T.ar).sort(), Object.keys(T.en).sort());
  const parts = new Set(Object.values(pods).flatMap((make) => deviceView(make()).parts.map((p) => p.key)));
  for (const key of parts) {
    assert.ok(T.en[`p_${key}`] && T.ar[`p_${key}`], `label for ${key}`);
  }
  // In Arabic every «لا» is followed by a verb.
  const texts = (v) => (typeof v === 'string' ? [v] : typeof v === 'function' ? [v(1), v(2), v(3)] : Object.values(v).flatMap(texts));
  for (const text of Object.values(T.ar).flatMap(texts)) {
    for (const m of text.matchAll(/(?:^|[\s،(])و?لا\s+(\S+)/g)) {
      assert.match(m[1], /^[يتنأ]/, `«لا ${m[1]}» in: ${text}`);
    }
  }
});

test('the page shows a device without its location, and its state only as the bridge shows it', () => {
  const v = deviceView(pods.air());
  assert.deepEqual(Object.keys(v).sort(), ['alive', 'caps', 'expect', 'hkOnly', 'homekit', 'id', 'kind', 'model', 'name', 'now', 'parts', 'room', 'sensors', 'settings']);
  assert.equal(v.now, null, 'nothing from the account\'s copy, which may be old');
  const live = deviceView(pods.air(), true, { on: true, mode: 'cool', target: 22, unit: 'C', temp: 25.5 });
  assert.deepEqual(live.now, { on: true, mode: 'cool', target: 22, unit: 'C', temp: 25.5 });
});

test('diagnostics carry no key, and wiping removes only this plugin\'s folder', () => {
  const storage = tmpDir();
  const paths = pluginPaths(storage);
  writeJson(paths.account, { apiKey: 'SECRETKEY123456' });
  writeJson(paths.devices, { at: 1, pods: { AIR00001: pods.air() } });
  fs.writeFileSync(path.join(storage, 'config.json'), '{}');
  const text = buildReport({ paths, version: '0.0.0', config: { devices: [{ id: 'AIR00001' }] } });
  assert.ok(!text.includes('SECRETKEY123456') && !text.includes('AIR00001') && !text.includes('loc1'));
  assert.match(text, /Sensibo Air \[skyplus\] kind=ac/);
  assert.deepEqual(wipePluginData(storage), ['sensibo-easy']);
  assert.ok(fs.existsSync(path.join(storage, 'config.json')));
});

test('linking by email and password keeps the token and how it was linked, never the password', async () => {
  const { UiServer } = await import('../homebridge-ui/server.js');
  const storage = tmpDir();
  const paths = pluginPaths(storage);
  const ui = Object.create(UiServer.prototype);
  ui.paths = paths;
  ui.signIn = async (email, password) => {
    if (password !== 'right') { throw Object.assign(new Error('no'), { kind: 'login' }); }
    return { credential: 'Bearer TOK123', until: 9_999_999_999_999 };
  };
  ui.makeCloud = () => ({ pods: async () => [pods.air()] });
  await assert.rejects(ui.bring({ email: 'me@example.com', password: 'wrong' }), (e) => e.message === 'badlogin');
  const status = await ui.bring({ email: 'me@example.com', password: 'right' });
  assert.deepEqual([status.linked, status.via, status.devices.length], [true, 'password', 1]);
  const kept = fs.readFileSync(paths.account, 'utf8');
  assert.ok(kept.includes('Bearer TOK123') && !kept.includes('right') && !kept.includes('me@example.com'));
  assert.ok(!JSON.stringify(status).includes('TOK123'));
});

test('switching ways: both the API key and the password sign-in are kept, choosing either switches at once, never shown', async () => {
  const { UiServer } = await import('../homebridge-ui/server.js');
  const storage = tmpDir();
  const paths = pluginPaths(storage);
  const ui = Object.create(UiServer.prototype);
  ui.paths = paths;
  ui.signIn = async () => ({ credential: 'Bearer TOK123', until: 9_999_999_999_999 });
  const used = [];
  let refuse = null;
  ui.makeCloud = (k) => { used.push(k); return { pods: async () => { if (k === refuse) { throw Object.assign(new Error('no'), { kind: 'key' }); } return [pods.air()]; } }; };
  // With nothing kept, a switch is refused rather than staying where it was quietly.
  await assert.rejects(ui.bring({ use: 'key' }), (e) => e.message === 'nokey');
  let status = await ui.bring({ apiKey: 'KEY-EARLIER-1' });
  assert.deepEqual([status.via, status.held], ['key', ['key']]);
  status = await ui.bring({ email: 'me@example.com', password: 'right' });
  assert.deepEqual([status.via, status.held.sort()], ['password', ['key', 'password']]);
  assert.ok(!JSON.stringify(status).includes('KEY-EARLIER-1') && !JSON.stringify(status).includes('TOK123'));
  status = await ui.bring({ use: 'key' });
  assert.deepEqual([status.linked, status.via], [true, 'key']);
  assert.equal(used.at(-1), 'KEY-EARLIER-1');
  assert.equal(JSON.parse(fs.readFileSync(paths.account, 'utf8')).apiKey, 'KEY-EARLIER-1');
  status = await ui.bring({ use: 'password' });
  assert.deepEqual([status.via, used.at(-1)], ['password', 'Bearer TOK123']);
  // A kept sign-in that has ended is let go, and the page asks for it again; the key in use stays.
  await ui.bring({ use: 'key' });
  refuse = 'Bearer TOK123';
  await assert.rejects(ui.bring({ use: 'password' }), (e) => e.message === 'expired');
  status = ui.status();
  assert.deepEqual([status.via, status.held], ['key', ['key']]);
});

test('an account file from before keeps working: its one way counts as kept', async () => {
  const { heldOf } = await import('../homebridge-ui/server.js');
  assert.deepEqual(heldOf({ apiKey: 'Bearer T', via: 'password' }), { password: 'Bearer T' });
  assert.deepEqual(heldOf({ apiKey: 'K' }), { key: 'K' });
  assert.deepEqual(heldOf(null), {});
});
