import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** The settings page's server, started the way Homebridge UI starts it, from a copy of the plugin in `folder`. */
function startFrom(folder, storage) {
  for (const part of ['homebridge-ui', 'src', 'package.json']) {
    fs.cpSync(path.join(root, part), path.join(folder, part), { recursive: true });
  }
  fs.symlinkSync(path.join(root, 'node_modules'), path.join(folder, 'node_modules'), 'junction');
  return fork(path.join(folder, 'homebridge-ui', 'server.js'), [], {
    env: { ...process.env, HOMEBRIDGE_STORAGE_PATH: storage },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
}

test('the settings page\'s server starts from a folder with a space in its name, and answers', async (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'sensibo easy '));
  const folder = path.join(base, 'node modules', 'homebridge-sensibo-easy');
  const storage = path.join(base, 'home bridge');
  fs.mkdirSync(folder, { recursive: true });
  fs.mkdirSync(storage, { recursive: true });
  const child = startFrom(folder, storage);
  let said = '';
  child.stderr.on('data', (d) => { said += d; });
  t.after(() => {
    child.kill();
    fs.rmSync(base, { recursive: true, force: true });
  });

  const next = (wanted) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no "${wanted}" from the server within 10 s. It said: ${said.trim() || 'nothing'}`)), 10_000);
    const done = (fn, value) => { clearTimeout(timer); child.off('message', onMessage); child.off('exit', onExit); fn(value); };
    const onMessage = (m) => { if (m?.action === wanted) { done(resolve, m); } };
    const onExit = (code) => done(reject, new Error(`the server ended (code ${code}) before "${wanted}". It said: ${said.trim() || 'nothing'}`));
    child.on('message', onMessage);
    child.once('exit', onExit);
  });

  await next('ready');
  const answer = next('response');
  child.send({ action: 'request', requestId: 'one', path: '/status', body: {} });
  const res = await answer;
  assert.equal(res.payload.requestId, 'one');
  assert.equal(res.payload.success, true);
  assert.equal(res.payload.data.linked, false);
});
