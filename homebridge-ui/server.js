import fs from 'node:fs';
import { HomebridgePluginUiServer, RequestError } from '@homebridge/plugin-ui-utils';
import { describePod } from '../src/describe.js';
import { buildReport } from '../src/diagnostics.js';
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

class UiServer extends HomebridgePluginUiServer {
  constructor() {
    super();
    this.paths = pluginPaths(this.homebridgeStoragePath);
    this.onRequest('/status', () => this.status());
    this.onRequest('/bring', (payload) => this.bring(payload));
    this.onRequest('/unlink', () => this.unlink());
    this.onRequest('/diagnostics', (payload) => ({ text: buildReport({ paths: this.paths, version: PLUGIN_VERSION, config: payload?.config }) }));
    this.onRequest('/wipe', () => ({ removed: wipePluginData(this.homebridgeStoragePath) }));
    this.ready();
  }

  status() {
    const stored = readJson(this.paths.devices);
    const running = bridgeRunning(this.paths);
    const live = running ? readJson(this.paths.running)?.devices ?? {} : {};
    return {
      version: PLUGIN_VERSION,
      linked: Boolean(readJson(this.paths.account)?.apiKey),
      running,
      readAt: stored?.at ?? null,
      modes: MODES,
      modesReady: MODES_READY,
      keyPage: API_KEY_PAGE,
      devices: Object.values(stored?.pods ?? {}).map((pod) => deviceView(pod, live[String(pod.id)])),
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

  unlink() {
    fs.rmSync(this.paths.account, { force: true });
    return this.status();
  }
}

// Started by Homebridge UI as its own process; importing this file in a test starts nothing.
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(new URL(import.meta.url).pathname)) {
  (() => new UiServer())();
}
