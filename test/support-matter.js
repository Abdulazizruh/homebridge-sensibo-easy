// A real Homebridge Matter server for the tests: what the plugin registers is checked by
// matter.js itself, not by a stand-in. It is built but never put on the network.
import './support-udp.js';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// Homebridge does not export its inner files; they are reached by path.
const dist = path.dirname(createRequire(import.meta.url).resolve('homebridge'));
const inner = (file) => import(pathToFileURL(path.join(dist, file)).href);

/** @returns {Promise<{ matter: object, server: object, stop: () => Promise<void> }>} */
export async function realMatter(storage, port = 5599) {
  const { User } = await inner('user.js');
  User.setStoragePath(storage);
  const { MatterServer } = await inner('matter/server.js');
  const { clusterNames, deviceRequirements, deviceTypes } = await inner('matter/index.js');
  const server = new MatterServer({ port, uniqueId: '0E:AA:BB:CC:DD:01', storagePath: path.join(storage, 'matter'), displayName: 'Test', hideQRCode: true, deferOnline: true });
  await server.start();
  const matter = {
    deviceTypes, deviceRequirements, clusterNames,
    registerPlatformAccessories: (plugin, platform, list) => server.registerPlatformAccessories(plugin, platform, list),
    unregisterPlatformAccessories: (plugin, platform, list) => server.unregisterPlatformAccessories(plugin, platform, list),
    updateAccessoryState: (uuid, cluster, attributes, partId) => server.updateAccessoryState(uuid, cluster, attributes, partId),
    getAccessoryState: async (uuid, cluster, partId) => server.getAccessoryState(uuid, cluster, partId),
  };
  return { matter, server, stop: () => server.stop().catch(() => {}) };
}
