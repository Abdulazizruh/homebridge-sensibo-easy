import fs from 'node:fs';
import { HomebridgePluginUiServer, RequestError } from '@homebridge/plugin-ui-utils';
import { describePod } from '../src/describe.js';
import { buildReport } from '../src/diagnostics.js';
import { HapClient } from '../src/hap/client.js';
import { discover } from '../src/hap/discover.js';
import { readShape } from '../src/localLink.js';
import { SensiboCloud } from '../src/sensiboCloud.js';
import { API_KEY_PAGE, MODES, MODES_READY } from '../src/settings.js';
import { bridgeRunning, ensureDir, pluginPaths, readJson, wipePluginData, writeJson } from '../src/storage.js';

const PLUGIN_VERSION = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

/** What the settings page shows for one device. */
export function deviceView(pod, reachable) {
  const d = describePod(pod);
  return {
    id: d.id, kind: d.kind, model: d.model, name: d.name, room: d.room, parts: d.parts,
    sensors: d.sensors.length,
    alive: reachable ?? pod.connectionStatus?.isAlive !== false,
    homekit: Boolean(pod.homekitSupported),
  };
}

export class UiServer extends HomebridgePluginUiServer {
  constructor() {
    super();
    this.paths = pluginPaths(this.homebridgeStoragePath);
    this.onRequest('/status', () => this.status());
    this.onRequest('/bring', (payload) => this.bring(payload));
    this.onRequest('/unlink', () => this.unlink());
    this.onRequest('/local-scan', () => this.localScan());
    this.onRequest('/local-pair', (payload) => this.localPair(payload));
    this.onRequest('/local-unpair', (payload) => this.localUnpair(payload));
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
      running,
      readAt: stored?.at ?? null,
      modes: MODES,
      modesReady: MODES_READY,
      keyPage: API_KEY_PAGE,
      devices: Object.values(stored?.pods ?? {}).map((pod) => deviceView(pod, live[String(pod.id)])),
      // Which devices are linked on the home network, and whether that link answers now. Never the keys.
      local: Object.fromEntries(Object.entries(records).map(([id, r]) => [id, { name: r.name ?? r.hapId, ready: beat.local?.[id] ?? null }])),
    };
  }

  /** Checks the key with Sensibo, keeps it in this plugin's own folder, and brings every device. */
  async bring(payload) {
    const typed = String(payload?.apiKey ?? '').trim();
    const apiKey = typed || readJson(this.paths.account)?.apiKey;
    if (!apiKey) {
      throw new RequestError('nokey', { status: 400 });
    }
    let list;
    try {
      list = await new SensiboCloud(apiKey).pods();
    } catch (err) {
      throw new RequestError(err.kind === 'key' ? 'badkey' : 'away', { status: 502 });
    }
    const pods = Object.fromEntries((list ?? []).map((p) => [String(p.id), p]));
    ensureDir(this.paths.credentials);
    writeJson(this.paths.devices, { at: Date.now(), pods });
    if (typed) {
      writeJson(this.paths.account, { apiKey, at: Date.now() });
    }
    return this.status();
  }

  /** HomeKit accessories on the home network that are free to be linked, Sensibo ones first. */
  async localScan() {
    const taken = new Set(Object.values(readJson(this.paths.local) ?? {}).map((r) => r.hapId));
    const all = (await discover(4000)).filter((d) => !taken.has(d.hapId));
    const sensibo = all.filter((d) => /sensibo/i.test(`${d.name} ${d.model}`));
    return { found: (sensibo.length ? sensibo : all).filter((d) => !d.paired), linkedElsewhere: (sensibo.length ? sensibo : []).filter((d) => d.paired).map((d) => d.name) };
  }

  /** Links one device on the home network with its HomeKit setup code. The code itself is not kept. */
  async localPair(payload) {
    const { deviceId, hapId, address, port, name, pin } = payload ?? {};
    if (!deviceId || !hapId || !address || !port) {
      throw new RequestError('refused', { status: 400 });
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
    return this.status();
  }

  unlink() {
    fs.rmSync(this.paths.account, { force: true });
    return this.status();
  }
}

// Started by Homebridge UI as its own process; importing this file in a test starts nothing.
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(new URL(import.meta.url).pathname)) {
  (() => new UiServer())();
}
