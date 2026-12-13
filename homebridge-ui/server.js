import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { HomebridgePluginUiServer, RequestError } from '@homebridge/plugin-ui-utils';
import { describePod } from '../src/describe.js';
import { buildReport } from '../src/diagnostics.js';
import { HapClient } from '../src/hap/client.js';
import { discover, ownAddresses } from '../src/hap/discover.js';
import { hkId, isHomeKitOnly, podFromHomeKit } from '../src/homekitOnly.js';
import { readShape } from '../src/localLink.js';
import { SensiboCloud, signIn } from '../src/sensiboCloud.js';
import { API_KEY_PAGE, MODES, MODES_READY } from '../src/settings.js';
import { bridgeRunning, ensureDir, pluginPaths, readJson, wipePluginData, writeJson } from '../src/storage.js';

const PLUGIN_VERSION = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

/**
 * From everything HomeKit announces on the network, the devices that can be linked. Homebridge's own
 * bridges (this plugin's and other plugins') are left out: they are not devices, and typing a device's
 * code into one can only fail.
 */
/** The last six hex digits of a hardware address, or of the name a Sensibo announces itself by ("Sensibo-A1B2C3"). */
export function tailOf(text) {
  const m = /([0-9a-f]{6})$/i.exec(String(text ?? '').replace(/[^0-9a-z]/gi, ''));
  return m ? m[1].toUpperCase() : null;
}

/**
 * Which of the account's devices a device seen on the network is. Sensibo names it after the end of its
 * hardware address, and Sensibo tells us that address for every device, so nobody has to guess.
 * Neighbouring addresses (the same chip numbers its radios one after another) count as the same device.
 */
export function ownerOf(seen, pods) {
  const tail = tailOf(seen.name);
  if (!tail) {
    return null;
  }
  const near = (pod) => {
    const mine = tailOf(pod.macAddress);
    return mine ? Math.abs(parseInt(mine, 16) - parseInt(tail, 16)) : Infinity;
  };
  const best = [...pods].sort((a, b) => near(a) - near(b))[0];
  return best && near(best) <= 3 ? String(best.id) : null;
}

export function pickDevices(all, taken, mine) {
  const devices = all.filter((d) => !taken.has(d.hapId) && d.category !== 2 && !mine.has(d.address));
  const sensibo = (d) => /sensibo/i.test(`${d.name} ${d.model}`);
  return {
    found: devices.filter((d) => !d.paired).sort((a, b) => Number(sensibo(b)) - Number(sensibo(a))),
    linkedElsewhere: devices.filter((d) => d.paired && sensibo(d)).map((d) => d.name),
    seen: devices.length,
  };
}

/** What the settings page shows for one device. */
export function deviceView(pod, reachable, now = null) {
  const d = describePod(pod);
  return {
    id: d.id, kind: d.kind, model: d.model, name: d.name, room: d.room, parts: d.parts,
    // What this AC's remote offers in each mode, as Sensibo keeps it: shown on the page, and the choices built from it.
    caps: { byMode: d.caps.byMode, swing: d.caps.swing, toggle: d.caps.toggle },
    sensors: d.sensors.length,
    alive: reachable ?? pod.connectionStatus?.isAlive !== false,
    // As the bridge last showed it: on or off, mode, set and room temperature. Null while the bridge has not read it.
    now,
    // What can be set at Sensibo itself from this page.
    settings: {
      calTemp: Number(pod.sensorsCalibration?.temperature) || 0,
      calHum: Number(pod.sensorsCalibration?.humidity) || 0,
      react: pod.smartMode && pod.smartMode.type === 'temperature' && Number.isFinite(Number(pod.smartMode.lowTemperatureThreshold))
        ? { low: Number(pod.smartMode.lowTemperatureThreshold), high: Number(pod.smartMode.highTemperatureThreshold) } : null,
      boost: d.kind === 'purifier' && pod.pureBoostConfig ? { sensitive: String(pod.pureBoostConfig.sensitivity ?? 'N').toUpperCase() === 'S' } : null,
    },
    homekit: Boolean(pod.homekitSupported),
    hkOnly: Boolean(pod.homekitOnly),
    // The name the device announces itself by on the home network, as the Sensibo app shows under "Accessory name".
    expect: tailOf(pod.macAddress) ? `Sensibo-${tailOf(pod.macAddress)}` : null,
  };
}

/** The ways to connect kept in the account file, by way: { key?: apiKey, password?: 'Bearer …' }. Reads older files too. */
export function heldOf(account) {
  const held = { ...(account?.held ?? {}) };
  if (account?.keptKey && !held.key) {
    held.key = account.keptKey;
  }
  if (account?.apiKey && !held[account.via ?? 'key']) {
    held[account.via ?? 'key'] = account.apiKey;
  }
  return held;
}

export class UiServer extends HomebridgePluginUiServer {
  constructor() {
    super();
    this.paths = pluginPaths(this.homebridgeStoragePath);
    this.onRequest('/status', () => this.status());
    this.onRequest('/bring', (payload) => this.bring(payload));
    this.onRequest('/unlink', () => this.unlink());
    this.onRequest('/device-apply', (payload) => this.deviceApply(payload));
    this.onRequest('/local-scan', () => this.localScan());
    this.onRequest('/local-pair', (payload) => this.localPair(payload));
    this.onRequest('/local-unpair', (payload) => this.localUnpair(payload));
    this.onRequest('/hk-add', (payload) => this.hkAdd(payload));
    this.onRequest('/home-refresh', () => {
      // The bridge watches this file and has Apple Home read every accessory again.
      ensureDir(this.paths.root);
      writeJson(this.paths.homeRefresh, { at: Date.now() });
      return { ok: true, running: bridgeRunning(this.paths) };
    });
    this.onRequest('/main-first', () => {
      // The running bridge watches this file and makes the other parts of the devices it lists anew.
      if (!bridgeRunning(this.paths)) {
        return { ok: true, running: false };
      }
      writeJson(this.paths.mainFirst, { at: Date.now() });
      return { ok: true, running: true };
    });
    this.onRequest('/diagnostics', (payload) => ({ text: buildReport({ paths: this.paths, version: PLUGIN_VERSION, config: payload?.config }) }));
    this.onRequest('/wipe', () => ({ removed: wipePluginData(this.homebridgeStoragePath) }));
    this.ready();
  }

  status() {
    const stored = readJson(this.paths.devices);
    const running = bridgeRunning(this.paths);
    const beat = running ? readJson(this.paths.running) ?? {} : {};
    const live = beat.devices ?? {};
    const records = readJson(this.paths.local) ?? {};
    return {
      version: PLUGIN_VERSION,
      linked: Boolean(readJson(this.paths.account)?.apiKey),
      // How the account was linked: 'key' or 'password'. Never the key or the token itself.
      via: readJson(this.paths.account)?.apiKey ? (readJson(this.paths.account).via ?? 'key') : null,
      // Which ways to connect are kept here ('key', 'password'), so switching back needs nothing typed. Never their values.
      held: Object.keys(heldOf(readJson(this.paths.account))),
      running,
      // Saved options reach Apple Home without a restart; the page waits for the bridge to say what it did.
      liveOptions: running && beat.liveOptions === true,
      // Whether Matter is switched on for this bridge in Homebridge: the page offers the choice only then.
      matter: running && beat.matter === true,
      // Devices the Home app draws by another part than their main one: [{ id, name, as }]. Put right with the refresh button.
      drawnWrong: running && Array.isArray(beat.drawnWrong) ? beat.drawnWrong : [],
      applied: readJson(this.paths.applied),
      // The speed test's middle values so far, while it runs: { local: {n, median}, cloud: {n, median} }.
      speed: beat.speed ?? null,
      readAt: stored?.at ?? null,
      modes: MODES,
      modesReady: MODES_READY,
      keyPage: API_KEY_PAGE,
      devices: [...Object.values(stored?.pods ?? {}), ...Object.values(readJson(this.paths.homekit)?.pods ?? {})].map((pod) => deviceView(pod, live[String(pod.id)], beat.states?.[String(pod.id)] ?? null)),
      // Which devices are linked on the home network, and whether that link answers now. Never the keys.
      local: Object.fromEntries(Object.entries(records).map(([id, r]) => [id, { name: r.name ?? r.hapId, ready: beat.local?.[id] ?? null }])),
    };
  }

  /**
   * Links the account and brings every device. Either an API key, or the account's email and password:
   * the password is used once to sign in and is kept nowhere; only the token it gives is kept, in this
   * plugin's own folder, as the key is.
   */
  async bring(payload) {
    const before = readJson(this.paths.account) ?? {};
    const held = heldOf(before);
    let typed = String(payload?.apiKey ?? '').trim();
    let via = 'key';
    let until = null;
    if (!typed && (payload?.use === 'key' || payload?.use === 'password')) {
      // Switching to a way kept from before: its key or token, as it was linked then.
      typed = held[payload.use] ?? '';
      if (!typed) {
        throw new RequestError(payload.use === 'password' ? 'expired' : 'nokey', { status: 400 });
      }
      via = payload.use;
      until = via === 'password' ? before.heldUntil ?? before.until ?? null : null;
    }
    if (!typed && payload?.email && payload?.password) {
      try {
        const signed = await (this.signIn ?? signIn)(payload.email, payload.password);
        typed = signed.credential;
        until = signed.until;
        via = 'password';
      } catch (err) {
        throw new RequestError(err.kind === 'login' ? 'badlogin' : 'away', { status: 502 });
      }
    }
    const apiKey = typed || before.apiKey;
    if (!apiKey) {
      throw new RequestError('nokey', { status: 400 });
    }
    let list;
    try {
      list = await (this.makeCloud ? this.makeCloud(apiKey) : new SensiboCloud(apiKey)).pods();
    } catch (err) {
      if (err.kind === 'key' && payload?.use && held[payload.use]) {
        // A kept way that no longer works is let go, so the page asks for it afresh.
        delete held[payload.use];
        writeJson(this.paths.account, { ...before, held });
      }
      throw new RequestError(err.kind === 'key' ? (/^Bearer /.test(apiKey) ? 'expired' : 'badkey') : 'away', { status: 502 });
    }
    const pods = Object.fromEntries((list ?? []).map((p) => [String(p.id), p]));
    ensureDir(this.paths.credentials);
    writeJson(this.paths.devices, { at: Date.now(), pods });
    if (typed) {
      // Both ways are kept side by side (in this file, in the plugin's own folder): the one chosen last is in use,
      // and choosing the other again switches back with nothing typed.
      held[via] = apiKey;
      const heldUntil = via === 'password' ? until : before.heldUntil ?? (before.via === 'password' ? before.until : null);
      writeJson(this.paths.account, { apiKey, via, ...(via === 'password' && until ? { until } : {}), held, ...(heldUntil ? { heldUntil } : {}), at: Date.now() });
    }
    return this.status();
  }

  /**
   * Sends settings that live at Sensibo itself: reading corrections, Climate React's limits, Pure Boost's
   * sensitivity. Only what changed is sent; the answer says which of them Sensibo accepted.
   */
  async deviceApply(payload) {
    const apiKey = readJson(this.paths.account)?.apiKey;
    const stored = readJson(this.paths.devices);
    const pod = stored?.pods?.[String(payload?.deviceId)];
    if (!apiKey || !pod) {
      throw new RequestError('nokey', { status: 400 });
    }
    const cloud = this.makeCloud ? this.makeCloud(apiKey) : new SensiboCloud(apiKey);
    const now = deviceView(pod).settings;
    const done = {};
    const attempt = async (name, call) => {
      try {
        await call();
        done[name] = true;
      } catch (err) {
        if (err.kind === 'key' || err.kind === 'away') {
          throw new RequestError(err.kind === 'key' ? 'badkey' : 'away', { status: 502 });
        }
        done[name] = false;
      }
    };
    const num = (v) => (v === '' || v === null || v === undefined ? NaN : Number(v));
    const want = payload.settings ?? {};
    if (Number.isFinite(num(want.calTemp)) && num(want.calTemp) !== now.calTemp) {
      await attempt('calTemp', () => cloud.setCalibration(pod.id, { temperature: Math.max(-10, Math.min(10, num(want.calTemp))) }));
    }
    if (Number.isFinite(num(want.calHum)) && num(want.calHum) !== now.calHum) {
      await attempt('calHum', () => cloud.setCalibration(pod.id, { humidity: Math.max(-10, Math.min(10, num(want.calHum))) }));
    }
    if (now.react && Number.isFinite(num(want.low)) && Number.isFinite(num(want.high)) && (num(want.low) !== now.react.low || num(want.high) !== now.react.high)) {
      if (num(want.low) >= num(want.high)) {
        throw new RequestError('reactOrder', { status: 400 });
      }
      const sm = pod.smartMode;
      await attempt('react', () => cloud.setClimateReactConfig(pod.id, {
        ...sm, enabled: Boolean(sm.enabled), lowTemperatureThreshold: num(want.low), highTemperatureThreshold: num(want.high),
      }));
    }
    if (now.boost && typeof want.sensitive === 'boolean' && want.sensitive !== now.boost.sensitive) {
      await attempt('boost', () => cloud.setPureBoostConfig(pod.id, { ...pod.pureBoostConfig, sensitivity: want.sensitive ? 'S' : 'N' }));
    }
    // Read the device again, so the page shows what Sensibo now holds.
    try {
      const list = await cloud.pods();
      writeJson(this.paths.devices, { at: Date.now(), pods: Object.fromEntries((list ?? []).map((p) => [String(p.id), p])) });
    } catch { /* the page keeps the earlier values */ }
    return { ...this.status(), applied: done };
  }

  /** HomeKit accessories on the home network that are free to be linked, Sensibo ones first. */
  async localScan() {
    const taken = new Set(Object.values(readJson(this.paths.local) ?? {}).map((r) => r.hapId));
    const out = pickDevices(await (this.discover ?? discover)(9000), taken, new Set(ownAddresses()));
    const pods = Object.values(readJson(this.paths.devices)?.pods ?? {});
    // Say which of the account's devices each one is, so the page offers a device only its own.
    out.found = out.found.map((d) => ({ ...d, owner: ownerOf(d, pods) }));
    return out;
  }

  /** Links one device on the home network with its HomeKit setup code. The code itself is not kept. */
  async localPair(payload) {
    const { deviceId, hapId, address, port, name, pin } = payload ?? {};
    if (!deviceId || !hapId || !address || !port) {
      throw new RequestError('refused', { status: 400 });
    }
    // A device on the network that is known to be another of the account's devices is never linked here.
    const owner = ownerOf({ name }, Object.values(readJson(this.paths.devices)?.pods ?? {}));
    if (owner && owner !== String(deviceId)) {
      throw new RequestError('otherDevice', { status: 409 });
    }
    let pairing;
    let shape = null;
    try {
      pairing = await new HapClient({ address, port }).pairSetup(pin);
      const client = new HapClient({ address, port });
      await client.verify(pairing);
      shape = readShape(await client.accessories())?.shape ?? null;
      if (!shape) {
        // Not an air conditioner or a purifier: free it again so nothing is left half linked.
        await client.unpair(pairing).catch(() => {});
        throw Object.assign(new Error('nothing to control'), { kind: 'nothing' });
      }
      client.close();
    } catch (err) {
      throw new RequestError(err.kind ?? 'away', { status: 502 });
    }
    const records = readJson(this.paths.local) ?? {};
    records[String(deviceId)] = { hapId, name, address, port, shape, pairing, at: Date.now() };
    ensureDir(this.paths.credentials);
    writeJson(this.paths.local, records);
    return this.status();
  }

  /**
   * Adds a device by its HomeKit setup code alone, with no Sensibo account: links to it on the home network,
   * reads what it is from the device itself, and keeps both. The code itself is not kept.
   */
  async hkAdd(payload) {
    const { hapId, address, port, name, pin } = payload ?? {};
    if (!hapId || !address || !port) {
      throw new RequestError('refused', { status: 400 });
    }
    const id = hkId(hapId);
    let pairing;
    let pod;
    let shape;
    try {
      pairing = await (this.pairSetup ?? ((where, code) => new HapClient(where).pairSetup(code)))({ address, port }, pin);
      const client = (this.createClient ?? ((where) => new HapClient(where)))({ address, port });
      await client.verify(pairing);
      const db = await client.accessories();
      pod = podFromHomeKit(db, { hapId, name });
      shape = readShape(db)?.shape ?? null;
      if (!pod) {
        await client.unpair(pairing).catch(() => {});
        throw Object.assign(new Error('nothing to control'), { kind: 'nothing' });
      }
      client.close();
    } catch (err) {
      throw new RequestError(err.kind ?? 'away', { status: 502 });
    }
    ensureDir(this.paths.credentials);
    const records = readJson(this.paths.local) ?? {};
    records[id] = { hapId, name: pod.room.name, address, port, shape, pairing, homekitOnly: true, at: Date.now() };
    writeJson(this.paths.local, records);
    const kept = readJson(this.paths.homekit) ?? { pods: {} };
    kept.pods = { ...(kept.pods ?? {}), [id]: pod };
    writeJson(this.paths.homekit, kept);
    return { ...this.status(), added: id };
  }

  /** Frees the device (so it can be linked elsewhere) and forgets the link. */
  async localUnpair(payload) {
    const records = readJson(this.paths.local) ?? {};
    const record = records[String(payload?.deviceId)];
    if (record) {
      try {
        const client = new HapClient({ address: record.address, port: record.port, timeoutMs: 5000 });
        await client.verify(record.pairing);
        await client.unpair(record.pairing);
      } catch (err) {
        // The device did not hear us, so it may still hold the link. Keep our side unless the owner
        // asks to forget it anyway; a device left linked needs its HomeKit link reset on the device.
        if (!payload.force && err.kind !== 'unlinked') {
          throw new RequestError('unpairAway', { status: 502 });
        }
      }
      delete records[String(payload.deviceId)];
      writeJson(this.paths.local, records);
    }
    if (isHomeKitOnly(payload?.deviceId)) {
      // A device known from its HomeKit link alone is gone with the link.
      const kept = readJson(this.paths.homekit) ?? { pods: {} };
      delete kept.pods?.[String(payload.deviceId)];
      writeJson(this.paths.homekit, kept);
    }
    return this.status();
  }

  unlink() {
    fs.rmSync(this.paths.account, { force: true });
    return this.status();
  }
}

// Started by Homebridge UI as its own process; importing this file in a test starts nothing.
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  (() => new UiServer())();
}
