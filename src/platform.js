import fs from 'node:fs';

import { describePod } from './describe.js';
import { DeviceLink } from './deviceLink.js';
import { SensiboAccessory } from './homekit/accessory.js';
import { shortId } from './redact.js';
import { SensiboCloud } from './sensiboCloud.js';
import { FRESH_MS, MODES_READY, PLATFORM_NAME, PLUGIN_NAME, POLL_MS, UUID_NAMESPACE } from './settings.js';
import { HEARTBEAT_MS, ensureDir, pluginPaths, readJson, writeJson } from './storage.js';

/**
 * Homebridge dynamic platform. Glue only: it reads the settings and the API key, reads every
 * device from the account once a minute, and pairs each device the owner added with an accessory.
 */
export class SensiboEasyPlatform {
  /**
   * @param {import('homebridge').Logging} log
   * @param {import('homebridge').PlatformConfig} config
   * @param {import('homebridge').API} api
   * @param {{createCloud?: Function, pollMs?: number, gatherMs?: number, watch?: boolean, configPath?: string}} [overrides] test seam
   */
  constructor(log, config, api, overrides = {}) {
    this.log = log;
    this.config = config ?? {};
    this.api = api;
    this.overrides = overrides;
    this.cached = new Map(); // uuid -> PlatformAccessory restored by Homebridge
    this.devices = new Map(); // deviceId -> {link, handler, accessory}
    this.timers = new Set();
    this.paths = pluginPaths(api.user.storagePath());
    this.cloud = null;
    this.key = null;
    this.polling = null;
    this.polledAt = 0;
    this.said = new Set();
    this.stopping = false;

    api.on('didFinishLaunching', () => {
      this.start().catch((err) => this.log.error(`Startup failed: ${err.message}`));
    });
    api.on('shutdown', () => this.stop());
  }

  /** Called by Homebridge for every accessory it kept from the last run. */
  configureAccessory(accessory) {
    this.cached.set(accessory.UUID, accessory);
  }

  async start() {
    ensureDir(this.paths.root);
    this.#beat();
    this.#every(HEARTBEAT_MS, () => this.#beat());
    await this.reload();
    this.#every(this.overrides.pollMs ?? POLL_MS, () => this.poll());
    if (this.overrides.watch !== false) {
      const files = [this.overrides.configPath ?? this.api.user.configPath(), this.paths.account];
      const changed = () => {
        if (!this.stopping) {
          this.#fromFile();
          this.reload().catch((err) => this.log.warn(`The new settings were not applied: ${err.message}`));
        }
      };
      files.forEach((f) => fs.watchFile(f, { interval: 2000 }, changed));
      this.unwatch = () => files.forEach((f) => fs.unwatchFile(f, changed));
    }
  }

  stop() {
    this.stopping = true;
    this.timers.forEach((t) => clearInterval(t));
    this.unwatch?.();
    try {
      fs.rmSync(this.paths.running, { force: true });
    } catch { /* nothing to remove */ }
  }

  /** Applies the settings as they are now: used at start and whenever the owner saves a change. */
  async reload() {
    const key = readJson(this.paths.account)?.apiKey ?? null;
    if (!key) {
      this.#once('nokey', () => this.log.info('Open this plugin\'s settings and paste your Sensibo API key to bring your devices.'));
      this.#sync({});
      return;
    }
    if (key !== this.key) {
      this.key = key;
      this.cloud = this.overrides.createCloud ? this.overrides.createCloud(key) : new SensiboCloud(key);
      this.devices.forEach((d) => { d.link.cloud = this.cloud; });
    }
    const mode = this.config.mode ?? 'cloud';
    if (!MODES_READY.includes(mode)) {
      this.#once(`mode:${mode}`, () => this.log.warn('The local link is not in this version yet; devices are reached through Sensibo\'s cloud.'));
    }
    let pods = readJson(this.paths.devices)?.pods ?? {};
    const fresh = await this.#read();
    if (fresh) {
      pods = fresh;
    }
    this.#sync(pods);
    if (fresh) {
      this.#apply(fresh);
    }
  }

  /** Reads every device from the account and shows what changed. */
  async poll() {
    if (!this.cloud || this.stopping) {
      return;
    }
    const pods = await this.#read();
    if (pods) {
      this.#apply(pods);
    } else {
      this.devices.forEach((d) => d.link.missed());
    }
  }

  /** Opening the Home app reads again, unless it was read a moment ago. */
  refreshSoon() {
    if (Date.now() - this.polledAt > FRESH_MS && !this.polling) {
      this.polledAt = Date.now();
      this.poll();
    }
  }

  async #read() {
    if (this.polling) {
      return this.polling;
    }
    this.polling = (async () => {
      try {
        const list = await this.cloud.pods();
        this.polledAt = Date.now();
        const pods = Object.fromEntries((list ?? []).map((p) => [String(p.id), p]));
        writeJson(this.paths.devices, { at: Date.now(), pods });
        if (this.said.delete('away')) {
          this.log.info('Sensibo answers again.');
        }
        this.said.delete('key');
        return pods;
      } catch (err) {
        this.#once(err.kind === 'key' ? 'key' : 'away', () => this.log.warn(err.kind === 'key'
          ? 'Sensibo refused the API key. Paste a new one in this plugin\'s settings.'
          : `${err.message} Trying again every minute.`));
        return null;
      } finally {
        this.polling = null;
      }
    })();
    return this.polling;
  }

  #apply(pods) {
    for (const [id, d] of this.devices) {
      if (pods[id]) {
        d.link.apply(pods[id]);
      } else {
        d.link.missed();
      }
    }
  }

  /** One accessory per device the owner added; anything else this plugin made earlier is removed. */
  #sync(pods) {
    const { hap } = this.api;
    const wanted = new Set();
    let added = 0;
    for (const entry of this.config.devices ?? []) {
      const id = String(entry?.id ?? '');
      const pod = pods[id];
      if (!id || entry.enabled === false) {
        continue;
      }
      const uuid = hap.uuid.generate(UUID_NAMESPACE + id);
      wanted.add(uuid);
      let d = this.devices.get(id);
      if (!pod && !d) {
        // Not in the account now (or the account was not read yet): its accessory is kept as it is.
        continue;
      }
      const desc = describePod(pod ?? d.link.pod);
      const name = entry.name || desc.name;
      if (!d) {
        let accessory = this.cached.get(uuid);
        const isNew = !accessory;
        if (isNew) {
          accessory = new this.api.platformAccessory(name, uuid);
        }
        const link = new DeviceLink(id, { cloud: this.cloud, log: this.log, gatherMs: this.overrides.gatherMs });
        link.pod = pod;
        link.on('sent', () => {
          const t = setTimeout(() => this.poll(), 3000);
          t.unref?.();
        });
        const handler = new SensiboAccessory({ api: this.api, log: this.log, accessory, link, refreshSoon: () => this.refreshSoon() });
        d = { link, handler, accessory };
        this.devices.set(id, d);
        if (isNew) {
          handler.build(desc, entry, { look: this.config.look });
          this.api.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [accessory]);
          this.cached.set(uuid, accessory);
          added += 1;
          d.built = JSON.stringify([entry, this.config.look, desc.parts]);
          continue;
        }
      }
      const signature = JSON.stringify([entry, this.config.look, desc.parts]);
      if (d.built !== signature) {
        d.handler.build(desc, entry, { look: this.config.look });
        d.built = signature;
        this.api.updatePlatformAccessories([d.accessory]);
      }
    }
    const gone = [...this.cached.values()].filter((a) => !wanted.has(a.UUID));
    if (gone.length) {
      this.api.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, gone);
      for (const a of gone) {
        this.cached.delete(a.UUID);
        for (const [id, d] of this.devices) {
          if (d.accessory === a) {
            d.link.removeAllListeners();
            this.devices.delete(id);
          }
        }
      }
    }
    const count = this.devices.size;
    if ((this.lastCount ?? 0) !== count || added || gone.length) {
      this.lastCount = count;
      this.log.info(`${count} device${count === 1 ? '' : 's'} in HomeKit${added ? `, ${added} new` : ''}${gone.length ? `, ${gone.length} removed` : ''}.`);
    }
    const missing = (this.config.devices ?? []).filter((e) => e?.id && e.enabled !== false && Object.keys(pods).length && !pods[String(e.id)]);
    missing.forEach((e) => this.#once(`missing:${e.id}`, () => this.log.warn(`${e.name ?? shortId(e.id)} is not in the Sensibo account any more.`)));
  }

  /** The settings as saved on disk now, so a change applies without restarting the bridge. */
  #fromFile() {
    const file = readJson(this.overrides.configPath ?? this.api.user.configPath());
    const mine = (file?.platforms ?? []).find((p) => p?.platform === PLATFORM_NAME);
    if (mine) {
      this.config = mine;
    }
  }

  #beat() {
    try {
      writeJson(this.paths.running, { at: Date.now(), devices: Object.fromEntries([...this.devices].map(([id, d]) => [id, d.link.reachable])) });
    } catch { /* the next beat tries again */ }
  }

  #every(ms, fn) {
    const t = setInterval(fn, ms);
    t.unref?.();
    this.timers.add(t);
  }

  #once(key, fn) {
    if (!this.said.has(key)) {
      this.said.add(key);
      fn();
    }
  }
}
