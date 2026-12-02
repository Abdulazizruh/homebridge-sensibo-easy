import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SensiboCloud } from '../src/sensiboCloud.js';

const KEY = 'abcdef1234567890SECRET';
const answer = (status, body) => async (url, init) => {
  answer.last = { url: String(url), init };
  return { status, ok: status >= 200 && status < 300, json: async () => body };
};

test('pods are read with every field, and the key goes in the address only', async () => {
  const cloud = new SensiboCloud(KEY, { fetch: answer(200, { status: 'success', result: [{ id: 'A' }] }) });
  assert.deepEqual(await cloud.pods(), [{ id: 'A' }]);
  assert.match(answer.last.url, /\/users\/me\/pods\?fields=\*&apiKey=/);
});

test('one command carries the whole state', async () => {
  const cloud = new SensiboCloud(KEY, { fetch: answer(200, { status: 'success', result: { acState: { on: true } } }) });
  await cloud.setAcState('A', { on: true, mode: 'cool' });
  assert.equal(answer.last.init.method, 'POST');
  assert.deepEqual(JSON.parse(answer.last.init.body), { acState: { on: true, mode: 'cool' } });
});

test('a refused key, a busy service and silence are told apart, and the key never shows', async () => {
  await assert.rejects(new SensiboCloud(KEY, { fetch: answer(403, {}) }).pods(), (e) => e.kind === 'key');
  await assert.rejects(new SensiboCloud(KEY, { fetch: answer(429, {}) }).pods(), (e) => e.kind === 'busy');
  const down = async () => { throw new Error(`connect failed for ...apiKey=${KEY}`); };
  await assert.rejects(new SensiboCloud(KEY, { fetch: down }).pods(), (e) => e.kind === 'away' && !e.message.includes(KEY));
  await assert.rejects(new SensiboCloud(KEY, { fetch: answer(400, { status: 'error', reason: `bad ${KEY}` }) }).pods(), (e) => !e.message.includes(KEY));
  await assert.rejects(new SensiboCloud('', {}).pods(), (e) => e.kind === 'key');
});
