import fs from 'node:fs';

import { airQualityLevel, describePod, kindOf, nameFor, partShown } from './describe.js';
import { isHomeKitOnly } from './homekitOnly.js';
import { DeviceLink } from './deviceLink.js';
import { findAddress } from './hap/discover.js';
import { LocalLink } from './localLink.js';
import { MatterSide } from './matter/side.js';
import { SensiboAccessory } from './homekit/accessory.js';
import { shortId } from './redact.js';
import { SensiboCloud } from './sensiboCloud.js';
import { SensiboStream } from './sensiboStream.js';
import { SpeedTest } from './speedTest.js';
import { span } from './stats.js';
import { offerToEasyBridge } from './easyBridge.js';
import { FRESH_MS, MODES, PLATFORM_NAME, PLUGIN_NAME, POLL_MS, SLOW_POLL_MS, UUID_NAMESPACE } from './settings.js';
import { HEARTBEAT_MS, ensureDir, pluginPaths, readJson, writeJson } from './storage.js';

/**
 * Homebridge dynamic platform. Glue only: it reads the settings and the API key, reads every
 * device from the account once a minute, and pairs each device the owner added with an accessory.
 */
/** The gap between opening one device's link on the home network and the next. */
const LOCAL_GAP_MS = 500;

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
    this.changes = {}; // what the last saved change did in Apple Home, per device
    this.api = api;
    this.overrides = overrides;
    this.cached = new Map(); // uuid -> PlatformAccessory restored by Homebridge
    this.detached = new Map(); // uuid -> accessory of a device shown over Matter alone (built, not in HomeKit)
    this.devices = new Map(); // deviceId -> {link, handler, accessory}
    this.timers = new Set();
    this.paths = pluginPaths(api.user.storagePath());
    this.cloud = null;
    this.key = null;
    this.polling = null;
    this.polledAt = 0;
    this.said = new Set();
    this.stopping = false;

    // The Matter side exists only where Matter is switched on for this bridge in Homebridge (Homebridge 2).
    this.matterSide = null;
    try {
      if (api.matter && (typeof api.isMatterEnabled !== 'function' || api.isMatterEnabled())) {
        this.matterSide = new MatterSide({ api, log, plugin: PLUGIN_NAME, platform: PLATFORM_NAME });
      }
    } catch (err) {
      this.log.warn(`Matter could not be prepared: ${err.message} HomeKit is not affected.`);
    }

    api.on('didFinishLaunching', () => {
      // Inside the Easy Bridge app only; in Homebridge there is no such app and nothing is done.
      offerToEasyBridge(this);
      this.start().catch((err) => this.log.error(`Startup failed: ${err.message}`));
    });
    api.on('shutdown', () => this.stop());
  }

  /** Called by Homebridge for every accessory it kept from the last run. */
  configureAccessory(accessory) {
    this.cached.set(accessory.UUID, accessory);
    this.#pruneCached(accessory);
  }

  /** Called by Homebridge for every Matter accessory it kept from the last run. */
  configureMatterAccessory(accessory) {
    this.matterSide?.configure(accessory);
  }

  /**
   * How a device is shown: 'homekit' (as always), 'both', or 'matter' alone. The device's own choice comes first,
   * then the one for all devices. Without Matter on this bridge it is HomeKit, whatever was chosen.
   */
  via(entry) {
    if (!this.matterSide) {
      return 'homekit';
    }
    const pick = (v) => (v === 'both' || v === 'matter' || v === 'homekit' ? v : null);
    return pick(entry?.via) ?? pick(this.config.via) ?? 'homekit';
  }

  /**
   * Takes away, before Homebridge shows the bridge to Apple Home, the parts the owner has turned off. Homebridge
   * publishes the accessories as it saved them, before the account is read; a part turned off since was then
   * shown again at every start, and taken away a moment later, which a Home app could miss and keep as
   * No Response. Only parts plainly turned off go here, from what was brought last time; the rest waits for the account.
   */
  #pruneCached(accessory) {
    try {
      const pods = { ...(readJson(this.paths.devices)?.pods ?? {}), ...(readJson(this.paths.homekit)?.pods ?? {}) };
      const id = Object.keys(pods).find((x) => this.api.hap.uuid.generate(UUID_NAMESPACE + x) === accessory.UUID);
      if (!id) {
        return;
      }
      const desc = describePod(pods[id]);
      const entry = (this.config.devices ?? []).find((e) => String(e.id) === String(id));
      if (!entry || entry.enabled === false) {
        return;
      }
      const off = accessory.services.filter((svc) => svc.subtype && desc.parts.some((p) => p.key === svc.subtype) && !partShown(desc, entry, svc.subtype));
      off.forEach((svc) => accessory.removeService(svc));
      if (off.length) {
        this.removedAtStart = true;
      }
    } catch { /* the account brings it in order a moment later */ }
  }

  async start() {
    ensureDir(this.paths.root);
    ensureDir(this.paths.history);
    this.#beat();
    this.#every(HEARTBEAT_MS, () => this.#beat());
    this.#every(24 * 3600 * 1000, () => this.#daily());
    await this.reload();
    if (this.removedAtStart) {
      // Parts taken away while starting: Apple Home is told twice more a little later, so none stays as No Response.
      const t = setTimeout(() => this.refreshHome('parts turned off were taken away at start'), this.overrides.refreshAfterMs ?? 15_000);
      t.unref?.();
    }
    this.#beat(); // at once, so the settings page shows the devices as they are now
    this.#every(this.overrides.pollMs ?? POLL_MS, () => this.#tick());
    if (this.overrides.watch !== false) {
      const files = [this.overrides.configPath ?? this.api.user.configPath(), this.paths.account, this.paths.local];
      const changed = () => {
        if (!this.stopping) {
          this.#fromFile();
          this.changes = {};
          this.reload().then(() => this.#applied()).catch((err) => this.log.warn(`The new settings were not applied: ${err.message}`));
        }
      };
      files.forEach((f) => fs.watchFile(f, { interval: 2000 }, changed));
      const refresh = (now, before) => {
        if (!this.stopping && now.mtimeMs && now.mtimeMs !== before.mtimeMs) {
          this.refreshHome('asked from the settings page');
        }
      };
      fs.watchFile(this.paths.homeRefresh, { interval: 2000 }, refresh);
      // The same button, when the page lists devices drawn by another part: asked for by the owner, never by itself.
      const first = (now, before) => {
        if (!this.stopping && now.mtimeMs && now.mtimeMs !== before.mtimeMs) {
          this.mainFirst().catch((err) => this.log.warn(`Putting the main part first failed: ${err.message}`));
        }
      };
      fs.watchFile(this.paths.mainFirst, { interval: 2000 }, first);
      this.unwatch = () => {
        files.forEach((f) => fs.unwatchFile(f, changed));
        fs.unwatchFile(this.paths.homeRefresh, refresh);
        fs.unwatchFile(this.paths.mainFirst, first);
      };
    }
  }

  stop() {
    this.stopping = true;
    clearTimeout(this.beatTimer);
    this.timers.forEach((t) => clearInterval(t));
    this.unwatch?.();
    this.devices.forEach((d) => d.link?.stop?.());
    this.devices.forEach((d) => d.local?.stop());
    this.stream?.stop();
    clearTimeout(this.sweepTimer);
    this.matterSide?.stop();
    try {
      fs.rmSync(this.paths.running, { force: true });
    } catch { /* nothing to remove */ }
  }

  /** Applies the settings as they are now: used at start and whenever the owner saves a change. */
  async reload() {
    const mode = MODES.includes(this.config.mode) ? this.config.mode : 'cloud';
    this.mode = mode;
    const timing = this.config.measure === true && mode === 'hybrid';
    if (timing && !this.speed) {
      this.speed = new SpeedTest(this.log);
      this.log.info('Speed test is on: commands take turns between the home network and the cloud, and each one\'s time appears in the log.');
    } else if (!timing) {
      this.speed = null;
    }
    if (mode === 'local') {
      // Local only: nothing is asked of Sensibo. The devices are the ones brought earlier.
      this.stream?.stop();
      this.stream = null;
      const pods = readJson(this.paths.devices)?.pods ?? {};
      if (!Object.keys(pods).length) {
        this.#once('nolocal', () => this.log.info('Bring your devices once in this plugin\'s settings; after that, commands go faster on the home network. Internet still required.'));
      }
      this.#sync(pods);
      return;
    }
    const key = readJson(this.paths.account)?.apiKey ?? null;
    if (!key) {
      // Unlinked: nothing of the account stays in use, not the open stream, not the client, not the key in memory.
      this.stream?.stop();
      this.stream = null;
      this.cloud = null;
      this.key = null;
      this.devices.forEach((d) => { d.link.cloud = null; });
      if (!Object.keys(readJson(this.paths.homekit)?.pods ?? {}).length) {
        this.#once('nokey', () => this.log.info('Open this plugin\'s settings and link your Sensibo account, or link a device by its HomeKit code.'));
      }
      this.#sync({});
      return;
    }
    if (key !== this.key) {
      this.key = key;
      this.cloud = this.overrides.createCloud ? this.overrides.createCloud(key) : new SensiboCloud(key);
      this.devices.forEach((d) => { d.link.cloud = this.cloud; });
      this.stream?.stop();
      this.stream = null;
    }
    this.#listen(key);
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

  /** The regular read: every minute, or every 15 minutes while the event stream brings changes by itself. */
  #tick() {
    // History wants an entry every ten minutes even when nothing changed.
    this.devices.forEach((d) => d.handler.history && d.link.reachable && d.handler.history.add(d.link.pod?.measurements));
    if (Date.now() < (this.waitUntil ?? 0)) {
      return;
    }
    if (this.stream?.up && Date.now() - this.polledAt < (this.overrides.slowPollMs ?? SLOW_POLL_MS)) {
      return;
    }
    this.poll();
  }

  /** Opens Sensibo's event stream, so a change on the remote or in the Sensibo app shows at once. */
  #listen(key) {
    const make = this.overrides.createStream ?? (this.overrides.createCloud ? null : (k) => new SensiboStream(k));
    if (this.stream || !make) {
      return;
    }
    const stream = make(key);
    this.stream = stream;
    stream.on('hello', () => this.poll());
    stream.on('up', () => this.#once('stream', () => this.log.info('Live updates from Sensibo are on.')));
    stream.on('down', () => this.said.delete('stream'));
    stream.on('refused', () => this.#once('streamRefused', () => this.log.info(/^Bearer /.test(key)
      ? 'Live updates from Sensibo are not given to an email-and-password sign-in; changes made outside Apple Home (the remote, the Sensibo app) show whenever the Home app asks for the device, which it does while it shows it, and otherwise within a minute. Linking with an API key brings them at once.'
      : 'Sensibo refused live updates for this key; changes made outside Apple Home show within a minute.')));
    stream.on('measurements', (e) => {
      const d = this.devices.get(String(e.podId ?? e.id));
      if (!d?.link.pod || !e.measurements) {
        return;
      }
      d.link.measured((pod) => (e.podId
        ? { ...pod, motionSensors: (pod.motionSensors ?? []).map((s) => (String(s.id) === String(e.id) ? { ...s, measurements: { ...s.measurements, ...e.measurements } } : s)) }
        : { ...pod, measurements: { ...pod.measurements, ...e.measurements } }));
    });
    stream.on('changed', async (e) => {
      const d = this.devices.get(String(e.id));
      if (!d || !this.cloud) {
        return;
      }
      try {
        d.link.apply(await this.cloud.pod(d.link.id));
      } catch { /* the regular read catches up */ }
    });
    stream.start();
  }

  /** Reads every device from the account and shows what changed. */
  async poll() {
    if (!this.cloud || this.stopping || this.mode === 'local') {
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
    if (this.stream?.up || Date.now() < (this.waitUntil ?? 0)) {
      return; // the stream already keeps the state fresh, or Sensibo asked us to wait
    }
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
        if (err.retryAfterMs) {
          this.waitUntil = Date.now() + err.retryAfterMs;
        }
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
      if (isHomeKitOnly(id)) {
        continue; // known from the device itself, never from the account
      }
      if (pods[id]) {
        d.link.apply(pods[id]);
      } else {
        d.link.missed();
      }
    }
  }

  /** One accessory per device the owner added; anything else this plugin made earlier is removed. */
  #sync(accountPods) {
    const { hap } = this.api;
    const wanted = new Set();
    // Devices linked by their HomeKit code alone sit beside the account's devices and need no account.
    const hkPods = readJson(this.paths.homekit)?.pods ?? {};
    const pods = { ...accountPods, ...hkPods };
    const allRecords = readJson(this.paths.local) ?? {};
    const records = this.mode === 'cloud' ? Object.fromEntries(Object.entries(allRecords).filter(([id]) => isHomeKitOnly(id))) : allRecords;
    let added = 0;
    let moved = 0;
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
      const name = nameFor(desc, entry);
      if (!d) {
        let accessory = this.cached.get(uuid) ?? this.detached.get(uuid);
        const isNew = !this.cached.has(uuid);
        if (isNew) {
          accessory = new this.api.platformAccessory(name, uuid);
        }
        const link = new DeviceLink(id, { cloud: this.cloud, log: this.log, gatherMs: this.overrides.gatherMs, retryMs: this.overrides.secondTryMs, mode: isHomeKitOnly(id) ? 'local' : this.mode, speed: () => this.speed });
        link.pod = pod;
        link.on('change', () => {
          this.#beatSoon();
          this.#watchAnswer(id);
        });
        // The cloud gave no answer, or holds commands the device has not picked up: they may still land later,
        // so the device is read again shortly and the tiles show what really happened.
        link.on('failed', (err) => {
          if (err?.kind === 'away' || err?.kind === 'pending') {
            [5000, 20000].forEach((ms) => setTimeout(() => this.poll(), ms).unref?.());
          }
        });
        link.on('sent', () => {
          const t = setTimeout(() => this.poll(), 3000);
          t.unref?.();
        });
        const handler = new SensiboAccessory({ api: this.api, log: this.log, accessory, link, refreshSoon: () => this.refreshSoon(), historyDir: this.paths.history, answerMs: this.overrides.answerMs });
        d = { link, handler, accessory };
        this.devices.set(id, d);
        this.easy?.watch(id, link);
        d.fresh = isNew;
      }
      // A device with no account behind it is always reached on the home network.
      d.link.mode = isHomeKitOnly(id) ? 'local' : this.mode;
      d.link.cloud = isHomeKitOnly(id) ? null : this.cloud;
      d.link.name = name;
      this.#local(d, records[id], name);
      // Local only keeps every tile the owner ticked, so a change of mode never removes a tile (with its room,
      // name and automations) or changes how the device looks in the Home app: a part that needs Sensibo's
      // cloud shows No Response instead. Only the purifier's fan speed, which sits on its main tile, is left
      // out, so that tile keeps answering.
      const shown = d.link.mode === 'local' && desc.kind === 'purifier'
        ? { ...entry, features: { ...(entry.features ?? {}), fan: false } }
        : entry;
      const signature = JSON.stringify([shown, this.config.look, desc.parts]);
      const via = this.via(entry);
      let rebuilt = false;
      if (d.built !== signature) {
        const did = d.handler.build(desc, shown, { look: this.config.look });
        if (!d.fresh && did && (did.added.length || did.removed.length || did.renamed)) {
          this.changes[id] = did;
        }
        if (d.fresh && did?.removed?.length) {
          this.removedAtStart = true;
        }
        d.built = signature;
        rebuilt = true;
      }
      if (via === 'matter') {
        // Shown over Matter alone: taken out of HomeKit if it was there, and kept built beside it.
        if (this.cached.has(uuid)) {
          this.api.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [d.accessory]);
          this.cached.delete(uuid);
          moved += 1;
        }
        this.detached.set(uuid, d.accessory);
      } else {
        this.detached.delete(uuid);
        if (!this.cached.has(uuid)) {
          this.api.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [d.accessory]);
          this.cached.set(uuid, d.accessory);
          added += 1;
        } else if (rebuilt) {
          this.api.updatePlatformAccessories([d.accessory]);
        }
      }
      d.fresh = false;
      // The same parts, names and options over Matter, where the device is to be shown there.
      const matterSig = JSON.stringify([via, signature, entry.matterGroup !== false]);
      if (this.matterSide && d.matterSig !== matterSig) {
        d.matterSig = matterSig;
        d.matterWhat = via === 'homekit' ? null : { name, accessory: d.accessory, link: d.link, desc, entry: shown, group: entry.matterGroup !== false };
        this.matterSide.show(id, d.matterWhat)
          .catch((err) => this.log.warn(`[${name}] Matter: ${err.message} HomeKit is not affected.`));
      }
    }
    // A device no longer wanted that was over Matter alone has no HomeKit accessory to remove: it is closed here.
    for (const [id, d] of this.devices) {
      if (!wanted.has(d.accessory.UUID) && !this.cached.has(d.accessory.UUID)) {
        d.local?.stop();
        d.link.removeAllListeners();
        this.matterSide?.release(id);
        this.detached.delete(d.accessory.UUID);
        this.devices.delete(id);
      }
    }
    const gone = [...this.cached.values()].filter((a) => !wanted.has(a.UUID));
    if (gone.length) {
      this.api.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, gone);
      for (const a of gone) {
        this.cached.delete(a.UUID);
        for (const [id, d] of this.devices) {
          if (d.accessory === a) {
            d.local?.stop();
            d.link.removeAllListeners();
            this.matterSide?.release(id);
            this.devices.delete(id);
          }
        }
      }
    }
    const count = this.devices.size;
    const inHomeKit = [...this.devices.values()].filter((d) => this.cached.has(d.accessory.UUID)).length;
    const overMatter = this.matterSide ? [...this.devices.values()].filter((d) => this.via(this.#entry(d)) !== 'homekit').length : 0;
    const said = JSON.stringify([count, inHomeKit, overMatter]);
    if ((this.lastCount ?? '[0,0,0]') !== said || added || gone.length || moved) {
      this.lastCount = said;
      this.log.info(`${inHomeKit} device${inHomeKit === 1 ? '' : 's'} in HomeKit${added ? `, ${added} new` : ''}${gone.length ? `, ${gone.length} removed` : ''}${moved ? `, ${moved} moved to Matter alone` : ''}${overMatter ? `; ${overMatter} over Matter` : ''}.`);
    }
    if (moved) {
      // Apple Home is told to read the bridge again, so an accessory moved to Matter alone does not linger.
      const t = setTimeout(() => this.refreshHome('a device was moved to Matter alone'), this.overrides.refreshAfterMs ?? 15_000);
      t.unref?.();
    }
    this.#sweepMatter();
    const missing = (this.config.devices ?? []).filter((e) => e?.id && e.enabled !== false && !isHomeKitOnly(e.id) && Object.keys(accountPods).length && !accountPods[String(e.id)]);
    missing.forEach((e) => this.#once(`missing:${e.id}`, () => this.log.warn(`${e.name ?? shortId(e.id)} is not in the Sensibo account any more.`)));
  }

  #entry(d) {
    return (this.config.devices ?? []).find((e) => String(e?.id) === String(d.link.id)) ?? {};
  }

  /**
   * Matter accessories that belong to no device shown are removed, once the devices have been opened. A device
   * still waiting for the account keeps what Matter holds for it.
   */
  #sweepMatter() {
    if (!this.matterSide) {
      return;
    }
    clearTimeout(this.sweepTimer);
    this.sweepTimer = setTimeout(() => {
      const waiting = new Set((this.config.devices ?? []).filter((e) => e?.id && e.enabled !== false && this.via(e) !== 'homekit' && !this.devices.has(String(e.id))).map((e) => String(e.id)));
      this.matterSide.sweep(waiting).catch(() => {});
    }, this.overrides.matterSweepMs ?? 3000);
    this.sweepTimer.unref?.();
  }

  /** Starts, replaces or stops the link on the home network for one device, to match the settings. */
  #local(d, record, name) {
    const key = record ? JSON.stringify(record.pairing) : null;
    if (d.localKey === key) {
      return;
    }
    d.local?.stop();
    d.localKey = key;
    d.local = record
      ? new LocalLink(record, { log: this.log, name, findAddress: this.overrides.findAddress ?? findAddress, retryMs: this.overrides.retryMs })
      : null;
    d.link.setLocal(d.local);
    if (d.local) {
      // One after another with a short gap, not all at the same moment: six secure sessions opened together
      // at the start compete with each other and with whatever else the bridge is starting.
      const link = d.local;
      const gap = this.overrides.localGapMs ?? LOCAL_GAP_MS;
      const at = Math.max(Date.now(), (this.localNextAt ?? 0));
      this.localNextAt = at + gap;
      const wait = at - Date.now();
      if (wait <= 0) {
        link.start();
      } else {
        const t = setTimeout(() => {
          if (d.local === link && !link.stopped) {
            link.start();
          }
        }, wait);
        t.unref?.();
      }
    }
  }

  /**
   * Has Apple Home read every accessory's parts again. Apple Home reads them only when the bridge says its
   * accessories changed, and a Home app or home hub that missed one change keeps showing a removed part as
   * No Response. Each accessory gets a hidden detail (a hardware revision) and loses it a few seconds later:
   * two real changes, so Apple Home fetches the list twice and ends on the true one. Nothing shows in the Home app.
   */
  refreshHome(why, again = false) {
    const { Service, Characteristic: C } = this.api.hap;
    const infos = [...this.devices.values()].map((d) => d.accessory?.getService(Service.AccessoryInformation)).filter(Boolean);
    // A second ask within 30 seconds adds nothing: the first one's two changes are still on their way.
    if (!infos.length || (!again && Date.now() - (this.refreshedAt ?? 0) < (this.overrides.refreshGapMs ?? 30_000))) {
      return;
    }
    this.refreshedAt = Date.now();
    this.log.info(`Asking the Home app to read every accessory again (${why}). A part removed here that still shows as No Response there should go within a minute.`);
    const added = infos.filter((info) => !info.testCharacteristic(C.HardwareRevision));
    added.forEach((info) => info.addCharacteristic(C.HardwareRevision).updateValue('1.0'));
    const t = setTimeout(() => added.forEach((info) => {
      if (info.testCharacteristic(C.HardwareRevision)) {
        info.removeCharacteristic(info.getCharacteristic(C.HardwareRevision));
      }
    }), this.overrides.refreshMs ?? 5000);
    t.unref?.();
  }

  /** The devices shown in HomeKit that the Home app draws by another part than their main one. */
  #drawnWrong() {
    return [...this.devices].filter(([, d]) => this.cached.has(d.accessory.UUID) && d.handler.drawnBy);
  }

  /** One line in the log for each such device, once: what is seen, why, and where to put it right. */
  #sayDrawn() {
    this.saidDrawn ??= new Set();
    const wrong = new Map(this.#drawnWrong());
    for (const id of [...this.saidDrawn]) {
      if (!wrong.has(id)) {
        this.saidDrawn.delete(id);
      }
    }
    for (const [id, d] of wrong) {
      if (!this.saidDrawn.has(id)) {
        this.saidDrawn.add(id);
        const by = String(d.handler.drawnBy.displayName ?? '').replace(`${d.handler.name} `, '') || d.handler.drawnAs;
        this.log.warn(`${d.link.name ?? id}: the Home app draws it by another part (${by}), not by its main part, which was made after the others. To put it right, open the plugin settings and press "Refresh the Home app"; what that changes is written above the button.`);
      }
    }
  }

  /**
   * For every device the Home app draws by another part: its other parts are made anew, so the main part is
   * the lowest-numbered one. Asked for by the owner with the button, never by itself: what the Home app holds
   * about those other parts (a typed name, an automation, a scene) goes with it.
   * @returns {Promise<number>} how many devices were put right
   */
  async mainFirst() {
    const wrong = this.#drawnWrong();
    if (!wrong.length || this.stopping) {
      return 0;
    }
    await Promise.all(wrong.map(async ([id, d]) => {
      const parts = await d.handler.mainFirst(this.overrides.mainFirstMs);
      if (this.stopping) {
        return;
      }
      this.api.updatePlatformAccessories([d.accessory]);
      if (this.matterSide && d.matterWhat) {
        // The same parts over Matter, bound to the new ones: nothing changes for a Matter controller.
        await this.matterSide.show(id, d.matterWhat).catch((err) => this.log.warn(`[${d.link.name ?? id}] Matter: ${err.message} HomeKit is not affected.`));
      }
      this.log.info(`${d.link.name ?? id}: its ${parts.length} other parts were made anew, so the Home app draws it by its main part. Close the Home app and open it again if the tile still shows the old picture.`);
    }));
    if (this.stopping) {
      return 0;
    }
    this.refreshHome('devices drawn by another part were put right', true);
    const t = setTimeout(() => { if (!this.stopping) { this.#beat(); } }, this.overrides.mainFirstBeatMs ?? 2000); // the page stops listing them once the bridge has numbered the new parts
    t.unref?.();
    return wrong.length;
  }

  /** Says what a saved change did in Apple Home: in the log, and to the settings page, which waits for it. */
  #applied() {
    // A part taken away: Apple Home is told twice more a little later, as ticking it back and away again would.
    if (Object.values(this.changes).some((did) => did.removed?.length)) {
      const t = setTimeout(() => this.refreshHome('parts were removed'), this.overrides.refreshAfterMs ?? 15_000);
      t.unref?.();
    }
    for (const [id, did] of Object.entries(this.changes)) {
      const name = this.devices.get(id)?.link.name ?? id;
      const said = [did.renamed ? `named ${did.renamed}` : '', did.added.length ? `added ${did.added.join(', ')}` : '', did.removed.length ? `removed ${did.removed.join(', ')}` : ''].filter(Boolean).join('; ');
      this.log.info(`${name}: applied in Apple Home without a restart — ${said}.`);
    }
    try {
      writeJson(this.paths.applied, { at: Date.now(), devices: this.changes });
    } catch { /* the page then says it could not confirm */ }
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
      writeJson(this.paths.running, { at: Date.now(), devices: Object.fromEntries([...this.devices].filter(([, d]) => d.link.pod).map(([id, d]) => [id, d.link.reachable])),
        local: Object.fromEntries([...this.devices].filter(([, d]) => d.local).map(([id, d]) => [id, d.local.ready])),
        offers: Object.fromEntries([...this.devices].filter(([, d]) => d.local?.offers).map(([id, d]) => [id, d.local.offers])),
        drops: Object.fromEntries([...this.devices].filter(([, d]) => d.local?.drops).map(([id, d]) => [id, d.local.drops])),
        routes: Object.fromEntries([...this.devices].filter(([, d]) => d.link.lastRoute).map(([id, d]) => [id, d.link.lastRoute])),
        speed: this.speed?.report() ?? null, liveOptions: true, matter: Boolean(this.matterSide),
        drawnWrong: this.#drawnWrong().map(([id, d]) => ({ id, name: d.link.name ?? id, as: d.handler.drawnAs })),
        unconfirmed: Object.fromEntries([...this.devices].filter(([, d]) => d.link.unconfirmed).map(([id, d]) => [id, d.link.unconfirmedView])),
        // A short state per device for the settings page's list: on or off, mode, set and room temperature.
        states: Object.fromEntries([...this.devices].filter(([, d]) => d.link.pod).map(([id, d]) => {
          const ac = d.link.ac;
          const m = d.link.pod.measurements ?? {};
          const kind = kindOf(d.link.pod);
          return [id, { on: Boolean(ac.on), mode: ac.mode ?? null, target: ac.targetTemperature ?? null, unit: ac.temperatureUnit ?? 'C', temp: m.temperature ?? null,
            hum: m.humidity ?? null, fan: kind === 'purifier' ? ac.fanLevel ?? null : null,
            aq: kind === 'monitor' || kind === 'ac' ? airQualityLevel(d.link.pod) || null : null, co2: kind === 'monitor' ? m.co2 ?? null : null }];
        })) });
    } catch { /* the next beat tries again */ }
    try { this.#sayDrawn(); } catch { /* told at the next beat */ }
  }

  /**
   * As in the Samsung plugin: a line when a device stops answering (Apple Home then shows No Response) and
   * one when it answers again, with how long it was away. Not before it has answered once.
   */
  #watchAnswer(id) {
    const d = this.devices.get(id);
    if (!d?.link.pod) {
      return;
    }
    const now = d.link.reachable;
    if (d.answered === undefined) {
      d.answered = now;
      return;
    }
    if (now === d.answered) {
      return;
    }
    d.answered = now;
    const name = d.link.name ?? id;
    if (!now) {
      d.downSince = Date.now();
      this.log.info(`[${name}] stopped answering; Apple Home shows it as not responding until it answers again.`);
    } else if (d.downSince) {
      const gap = Date.now() - d.downSince;
      d.downSince = null;
      d.link.stats.gap(gap);
      this.log.info(`[${name}] answers again after ${span(gap)}.`);
    }
  }

  /** Once a day, one line per device about the last 24 hours. */
  #daily() {
    for (const [id, d] of this.devices) {
      d.link.stats.homeDrops = (d.local?.drops ?? 0) - (d.dropsSeen ?? 0);
      d.dropsSeen = d.local?.drops ?? 0;
      this.log.info(`[${d.link.name ?? id}] ${d.link.stats.summary(d.downSince)}`);
      d.link.stats.reset();
    }
  }

  /** A heartbeat now. */
  beatNow() {
    this.#beat();
  }

  /** A heartbeat a few seconds after a change, so the settings page shows the device as it is now. */
  #beatSoon() {
    if (this.beatTimer || this.stopping) {
      return;
    }
    this.beatTimer = setTimeout(() => {
      this.beatTimer = null;
      if (!this.stopping) {
        this.#beat();
      }
    }, 3000);
    this.beatTimer.unref?.();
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
