import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SensiboCloud } from '../src/sensiboCloud.js';

const KEY = 'abcdef1234567890SECRET';
const answer = (status, body) => async (url, init) => {
  answer.last = { url: String(url), init };
  return { status, ok: status >= 200 && status < 300, json: async () => body };
};

test('pods are read with every field, and the key goes in a header, never in the address', async () => {
  const cloud = new SensiboCloud(KEY, { fetch: answer(200, { status: 'success', result: [{ id: 'A' }] }) });
  assert.deepEqual(await cloud.pods(), [{ id: 'A' }]);
  assert.match(answer.last.url, /\/users\/me\/pods\?fields=\*$/);
  assert.ok(!answer.last.url.includes(KEY));
  assert.equal(answer.last.init.headers['X-Api-Key'], KEY);
});

test('when Sensibo asks to wait, the wait it names is kept', async () => {
  const busy = async () => ({ status: 429, ok: false, headers: new Map([['retry-after', '90']]), json: async () => ({}) });
  await assert.rejects(new SensiboCloud(KEY, { fetch: busy }).pods(), (e) => e.kind === 'busy' && e.retryAfterMs === 90_000);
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

test('a command the device did not take is a refusal, and the light is changed on its own', async () => {
  const failed = new SensiboCloud(KEY, { fetch: answer(200, { status: 'success', result: { status: 'Failed', failureReason: 'PodOffline', acState: { on: false } } }) });
  await assert.rejects(failed.setAcState('A', { on: true }), (e) => e.kind === 'refused' && /PodOffline/.test(e.message));
  const cloud = new SensiboCloud(KEY, { fetch: answer(200, { status: 'success', result: { status: 'Success', acState: { light: 'off' } } }) });
  assert.deepEqual((await cloud.setAcProperty('A', 'light', 'off')).acState, { light: 'off' });
  assert.equal(answer.last.init.method, 'PATCH');
  assert.match(answer.last.url, /\/pods\/A\/acStates\/light$/);
  assert.deepEqual(JSON.parse(answer.last.init.body), { newValue: 'off' });
});

test('signing in with email and password: sent as a form, the token comes back as a Bearer credential and travels in Authorization', async () => {
  const { signIn, authHeaders } = await import('../src/sensiboCloud.js');
  let seen;
  const ok = async (url, init) => { seen = { url: String(url), init }; return { status: 200, ok: true, json: async () => ({ access_token: 'TOK123', expires_in: 3600 }) }; };
  const signed = await signIn(' me@example.com ', 'p@ss word', { fetch: ok });
  assert.equal(signed.credential, 'Bearer TOK123');
  assert.ok(signed.until > Date.now());
  assert.equal(seen.url, 'https://home.sensibo.com/o/token/');
  const form = new URLSearchParams(seen.init.body);
  assert.deepEqual([form.get('username'), form.get('password'), form.get('grant_type')], ['me@example.com', 'p@ss word', 'password']);
  assert.ok(!seen.url.includes('p@ss'));
  await assert.rejects(signIn('a', 'b', { fetch: async () => ({ status: 400, ok: false, json: async () => ({ error: 'invalid_grant' }) }) }), (e) => e.kind === 'login');
  assert.deepEqual(authHeaders('Bearer TOK123'), { Authorization: 'Bearer TOK123' });
  assert.deepEqual(authHeaders('abc'), { 'X-Api-Key': 'abc' });
  const cloud = new SensiboCloud('Bearer TOK123', { fetch: answer(200, { status: 'success', result: [] }) });
  await cloud.pods();
  assert.equal(answer.last.init.headers.Authorization, 'Bearer TOK123');
  assert.equal(answer.last.init.headers['X-Api-Key'], undefined);
});
