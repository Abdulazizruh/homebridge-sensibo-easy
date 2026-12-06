import fs from 'node:fs';
import path from 'node:path';
import { STORAGE_DIR_NAME } from './settings.js';

/** All paths this plugin owns. Everything lives under one folder so wiping or
 * removing the plugin can never touch another plugin's files. */
export function pluginPaths(homebridgeStoragePath) {
  const root = path.join(homebridgeStoragePath, STORAGE_DIR_NAME);
  return {
    root,
    credentials: path.join(root, 'credentials'),
    // The API key. Never in the settings, never in the log.
    account: path.join(root, 'credentials', 'account.json'),
    // The local links: for each device linked on the home network, what is needed to talk to it.
    local: path.join(root, 'credentials', 'local.json'),
    // What was brought from the account for each device: name, room, model, what it can do, last state.
    devices: path.join(root, 'devices.json'),
    // Devices linked by their HomeKit code alone, with no Sensibo account: what was read from each one.
    homekit: path.join(root, 'homekit.json'),
    // Written by the settings page to ask the bridge to have Apple Home read every accessory's parts again.
    homeRefresh: path.join(root, 'home-refresh.json'),
    // Written by the same button when devices are drawn by another part than their main one: their other parts are made anew.
    mainFirst: path.join(root, 'main-first.json'),
    // The last name given to each device in the settings, kept after it is removed.
    names: path.join(root, 'names.json'),
    // Temperature and humidity over time, for the Eve app.
    history: path.join(root, 'history'),
    // Written every minute while this plugin's bridge runs, removed when it stops.
    running: path.join(root, 'running.json'),
    // What the bridge last applied from saved settings without a restart, so the settings page can confirm it.
    applied: path.join(root, 'applied.json'),
  };
}

export function ensureDir(dir, mode = 0o700) {
  fs.mkdirSync(dir, { recursive: true, mode });
}

export function readJson(file, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

/** Atomic write: a crash mid-write never leaves a half file behind. */
export function writeJson(file, value) {
  ensureDir(path.dirname(file));
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/** Whether this plugin's bridge is running now: its heartbeat is fresh. */
export const HEARTBEAT_MS = 60_000;
export function bridgeRunning(paths, now = Date.now()) {
  const beat = readJson(paths.running);
  return Boolean(beat && Number.isFinite(beat.at) && now - beat.at < HEARTBEAT_MS * 2.5);
}

/**
 * Delete this plugin's own data. Refuses anything that is not the plugin's
 * dedicated folder directly under the Homebridge storage path.
 * @returns {string[]} what was removed
 */
export function wipePluginData(homebridgeStoragePath) {
  const paths = pluginPaths(homebridgeStoragePath);
  const expected = path.join(path.resolve(homebridgeStoragePath), STORAGE_DIR_NAME);
  if (path.resolve(paths.root) !== expected || path.basename(expected) !== STORAGE_DIR_NAME) {
    throw new Error('Refusing to wipe: unexpected storage path.');
  }
  const removed = [];
  if (fs.existsSync(paths.root)) {
    fs.rmSync(paths.root, { recursive: true, force: true });
    removed.push(path.relative(homebridgeStoragePath, paths.root));
  }
  return removed;
}
