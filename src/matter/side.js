// The Matter side of the bridge, next to HomeKit and never in its way.
//
// A device is built once, for HomeKit, as it always was. Where Matter is switched on for this bridge and chosen
// for a device, this shows the same device over Matter too: the same parts and names (see parts.js), the same
// state (the device's link), and commands through the same link and rules. HomeKit does not know this exists:
// anything that goes wrong here is said in the log and HomeKit carries on.

import { UUID_NAMESPACE } from '../settings.js';
import { partsOf } from './parts.js';

/** A registration that fails (the Matter server still starting) is tried again this often. */
const RETRY_MS = 5_000;
const RETRIES = 6;

export class MatterSide {
  /**
   * @param {object} options
   * @param {import('homebridge').API} options.api
   * @param {import('homebridge').Logging} options.log
   * @param {string} options.plugin plugin identifier
   * @param {string} options.platform platform name
   */
  constructor({ api, log, plugin, platform }) {
    this.api = api;
    this.matter = api.matter;
    this.log = log;
    this.plugin = plugin;
    this.platform = platform;
    /** uuid -> what is registered in this run: { kind, targets } (targets are swapped on a reopen). */
    this.live = new Map();
    /** uuid -> accessory kept by Homebridge from an earlier run. */
    this.kept = new Map();
    /** device id -> the uuids shown for it, with what undoes their listeners. */
    this.shown = new Map();
    this.tries = new Map();
    this.timers = new Set();
    this.stopped = false;
  }

  /** Homebridge hands back what it kept; it is registered again (handlers are not kept) or swept. */
  configure(accessory) {
    this.kept.set(accessory.UUID, accessory);
  }

  uuid(deviceId, key) {
    return this.api.hap.uuid.generate(`${UUID_NAMESPACE}${deviceId}:matter:${key}`);
  }

  /**
   * Where a part of a device is over Matter: the accessory, and the part inside it when the device is shown as
   * one accessory holding its parts.
   * @returns {{ uuid: string, partId?: string } | null}
   */
  where(deviceId, key) {
    return this.shown.get(deviceId)?.places.get(key) ?? null;
  }

  /**
   * Shows a device over Matter as HomeKit shows it: its parts held in one accessory (`group`), or one Matter
   * accessory for each part where the owner chose that.
   * @param {string} deviceId
   * @param {{ name: string, accessory: object, link: object, desc: object, entry: object, group?: boolean } | null} what
   *   null takes the device off Matter
   */
  async show(deviceId, what) {
    this.release(deviceId);
    if (this.stopped || !what) {
      return;
    }
    const { Characteristic: C, Service: S, CharacteristicEventTypes: E } = this.api.hap;
    const parts = partsOf({ hap: this.api.hap, matter: this.matter, accessory: what.accessory, link: what.link, desc: what.desc, entry: what.entry });
    if (!parts.length) {
      return;
    }
    const undo = [];
    const items = parts.map((p) => ({ ...p, target: { handlers: p.handlers, state: p.state } }));
    // Several parts are held in one accessory, as HomeKit shows the device, unless the owner chose otherwise.
    const whole = what.group !== false && items.length > 1;
    const groups = whole ? [items] : items.map((i) => [i]);
    const info = what.accessory.getService(S.AccessoryInformation);
    const common = {
      manufacturer: 'Sensibo',
      model: String(info?.getCharacteristic(C.Model).value || what.desc.model || 'Sensibo').slice(0, 32),
    };
    const uuids = [];
    const fresh = [];
    const places = new Map();
    for (const group of groups) {
      // The identity of a whole carries its shape: a controller that meets the same identity with other parts
      // keeps a broken record of it, so another shape is another accessory.
      const shape = group.map((i) => `${i.key}=${i.signature}`).join(',');
      const uuid = whole ? this.uuid(deviceId, `whole:${shape}`) : this.uuid(deviceId, group[0].key);
      const kind = whole ? shape : group[0].signature;
      const before = this.live.get(uuid);
      if (before && before.kind !== kind) {
        await this.#unregister([uuid]); // another kind now: a new endpoint
      }
      const targets = new Map(group.map((i) => [whole ? i.key : '', i.target]));
      group.forEach((i) => places.set(i.key, whole ? { uuid, partId: i.key } : { uuid }));
      if (this.live.has(uuid)) {
        this.live.get(uuid).targets = targets;
      } else {
        this.live.set(uuid, { kind, targets });
        fresh.push(whole
          ? {
              ...common,
              UUID: uuid,
              displayName: String(what.name).slice(0, 32),
              deviceType: this.matter.deviceTypes.BridgedNode,
              serialNumber: String(deviceId).slice(0, 32),
              context: { device: deviceId, whole: true },
              parts: group.map((i) => ({
                id: i.key,
                displayName: i.name,
                deviceType: i.type,
                clusters: i.target.state(),
                handlers: this.#handlers(uuid, i.key, i.target.handlers),
              })),
            }
          : {
              ...common,
              UUID: uuid,
              displayName: group[0].name,
              deviceType: group[0].type,
              serialNumber: String(`${deviceId}-${group[0].key}`).slice(0, 32),
              context: { device: deviceId, part: group[0].key },
              clusters: group[0].target.state(),
              handlers: this.#handlers(uuid, '', group[0].target.handlers),
            });
      }
      uuids.push(uuid);
      // What the device reports reaches its link first (and HomeKit's values); each change is passed on.
      let queued = false;
      const tell = () => {
        if (queued) {
          return;
        }
        queued = true;
        queueMicrotask(() => {
          queued = false;
          this.#push(uuid).catch(() => {});
        });
      };
      what.link.on('change', tell);
      undo.push(() => what.link.removeListener('change', tell));
      for (const { follow } of group) {
        for (const c of follow) {
          c.on(E.CHANGE, tell);
          undo.push(() => c.removeListener(E.CHANGE, tell));
        }
      }
    }
    this.shown.set(deviceId, { uuids, undo, places });
    if (fresh.length) {
      try {
        await this.matter.registerPlatformAccessories(this.plugin, this.platform, fresh);
        // Homebridge leaves out, with a line in the log, an accessory the Matter server refused.
        const missing = typeof this.matter.getAccessory === 'function' ? fresh.filter((a) => !this.matter.getAccessory(a.UUID)) : [];
        if (missing.length) {
          missing.forEach((a) => this.live.delete(a.UUID));
          this.log.warn(`[${what.name}] the Matter server did not take ${missing.map((a) => a.displayName).join(', ')}. HomeKit is not affected.`);
        }
        fresh.forEach((a) => this.kept.delete(a.UUID));
        if (whole) {
          this.log.info(`[${what.name}] shown over Matter as one accessory holding its ${items.length} parts (${items.map((i) => i.name).join(', ')}).`);
        }
      } catch (err) {
        fresh.forEach((a) => this.live.delete(a.UUID));
        // The bridge's Matter server may still be starting: tried again a few times, quietly.
        const tries = (this.tries.get(deviceId) ?? 0) + 1;
        if (tries <= RETRIES && !this.stopped) {
          this.tries.set(deviceId, tries);
          const timer = setTimeout(() => {
            this.timers.delete(timer);
            if (this.shown.has(deviceId)) {
              this.show(deviceId, what).catch(() => {});
            }
          }, RETRY_MS);
          timer.unref?.();
          this.timers.add(timer);
          return;
        }
        this.log.warn(`[${what.name}] could not be shown over Matter: ${err.message} HomeKit is not affected.`);
        return;
      }
      this.tries.delete(deviceId);
    }
    // Kept from an earlier run or shown a moment ago: brought to the present values.
    await Promise.all(uuids.map((uuid) => this.#push(uuid, true).catch(() => {})));
  }

  /** One set of handlers for the life of the endpoint; they call whatever is behind it now. */
  #handlers(uuid, part, shape) {
    const out = {};
    for (const [cluster, commands] of Object.entries(shape)) {
      out[cluster] = {};
      for (const name of Object.keys(commands)) {
        out[cluster][name] = async (args) => {
          const now = this.live.get(uuid)?.targets?.get(part)?.handlers?.[cluster]?.[name];
          if (!now || this.stopped) {
            throw new Error('The device is not open.');
          }
          await now(args ?? {});
          // What the device really does now (a speed it does not have, a mode it refused) is shown again.
          setTimeout(() => this.#push(uuid, true).catch(() => {}), 50).unref?.();
        };
      }
    }
    return out;
  }

  /** Sends what changed since the last time (everything when `all`). */
  async #push(uuid, all = false) {
    const entry = this.live.get(uuid);
    if (!entry?.targets || this.stopped) {
      return;
    }
    entry.sent = all ? {} : entry.sent ?? {};
    for (const [part, target] of entry.targets) {
      let state;
      try {
        state = target.state();
      } catch {
        continue;
      }
      for (const [cluster, attributes] of Object.entries(state)) {
        // A reading Sensibo has not given yet is left as it was.
        const known = Object.fromEntries(Object.entries(attributes).filter(([k, v]) => v !== null || k === 'percentSetting'));
        const key = `${part}/${cluster}`;
        const text = JSON.stringify(known);
        if (entry.sent[key] === text || !Object.keys(known).length) {
          continue;
        }
        entry.sent[key] = text;
        try {
          await this.matter.updateAccessoryState(uuid, cluster, known, part || undefined);
        } catch (err) {
          this.log.debug?.(`Matter state not updated (${cluster}): ${err.message}`);
        }
      }
    }
  }

  /** The device is closed (to be opened again, or for good): its listeners go, its endpoints stay. */
  release(deviceId) {
    const shown = this.shown.get(deviceId);
    if (!shown) {
      return;
    }
    shown.undo.forEach((off) => off());
    shown.uuids.forEach((uuid) => {
      const e = this.live.get(uuid);
      if (e) {
        e.targets = null;
      }
    });
    this.shown.delete(deviceId);
  }

  async #unregister(uuids) {
    const list = uuids.filter((uuid) => this.live.has(uuid) || this.kept.has(uuid));
    if (!list.length) {
      return;
    }
    list.forEach((uuid) => {
      this.live.delete(uuid);
      this.kept.delete(uuid);
    });
    try {
      await this.matter.unregisterPlatformAccessories(this.plugin, this.platform, list.map((UUID) => ({ UUID, uuid: UUID })));
    } catch (err) {
      this.log.debug?.(`Matter accessory not removed: ${err.message}`);
    }
  }

  /**
   * Whatever is registered, now or from an earlier run, and belongs to no device shown: removed. What was kept
   * for a device still `waiting` (its account not read yet) stays, so a slow start does not lose it.
   */
  async sweep(waiting = new Set()) {
    if (this.stopped) {
      return 0; // shutting down: what Matter holds stays, with its rooms, for the next start
    }
    const wanted = new Set([...this.shown.values()].flatMap((s) => s.uuids));
    const held = (uuid) => waiting.has(String(this.kept.get(uuid)?.context?.device ?? ''));
    const gone = [...new Set([...this.live.keys(), ...this.kept.keys()])].filter((uuid) => !wanted.has(uuid) && !held(uuid));
    await this.#unregister(gone);
    return gone.length;
  }

  stop() {
    this.stopped = true;
    this.timers.forEach((timer) => clearTimeout(timer));
    [...this.shown.keys()].forEach((id) => this.release(id));
  }
}
