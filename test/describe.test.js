import assert from 'node:assert/strict';
import { test } from 'node:test';
import { airQualityLevel, describePod, partShown } from '../src/describe.js';
import { cleanState } from '../src/deviceLink.js';
import { pods } from './support.js';

const keys = (d) => d.parts.map((p) => p.key);

test('an Air with a room sensor offers what it reports, and nothing else', () => {
  const d = describePod(pods.air());
  assert.equal(d.kind, 'ac');
  assert.equal(d.model, 'Sensibo Air');
  assert.deepEqual(keys(d), ['heat', 'auto', 'fan', 'swing', 'swingH', 'dry', 'fanMode', 'light', 'humidity', 'filter', 'filterReset', 'climateReact', 'motion', 'roomTemp', 'occupancy', 'history', 'timer', 'sync']);
  assert.deepEqual(d.caps.fanSteps, ['quiet', 'low', 'medium', 'high']);
  assert.equal(d.caps.fanAuto, true);
  assert.deepEqual(d.caps.hkModes, ['cool', 'heat', 'auto']);
});

test('a Sky with a simple remote offers only fan speed, humidity and the trial parts', () => {
  const d = describePod(pods.sky());
  assert.deepEqual(keys(d), ['fan', 'humidity', 'climateReact', 'occupancy', 'history', 'timer', 'sync']);
  assert.deepEqual(d.caps.temps.cool, { min: 18, max: 26, unit: 'C', step: 1 });
});

test('an Air Pro adds air quality and CO2', () => {
  const k = keys(describePod(pods.airPro()));
  assert.ok(k.includes('airQuality') && k.includes('co2'));
  assert.ok(!k.includes('motion') && !k.includes('climateReact'));
});

test('a Pure is an air purifier, an Elements is a monitor', () => {
  assert.equal(describePod(pods.pure()).kind, 'purifier');
  assert.deepEqual(keys(describePod(pods.pure())), ['fan', 'pureBoost', 'light', 'airQuality', 'filter', 'filterReset']);
  const e = describePod(pods.elements());
  assert.equal(e.kind, 'monitor');
  assert.deepEqual(keys(e), ['temperature', 'humidity', 'airQuality', 'co2', 'history']);
});

test('a tick wins over the default; trial parts start unticked', () => {
  const d = describePod(pods.air());
  assert.equal(partShown(d, {}, 'fan'), true);
  assert.equal(partShown(d, {}, 'timer'), false);
  assert.equal(partShown(d, { features: { fan: false, timer: true } }, 'fan'), false);
  assert.equal(partShown(d, { features: { timer: true } }, 'timer'), true);
  assert.equal(partShown(d, { features: { co2: true } }, 'co2'), false, 'a part the device lacks is never shown');
});

test('air quality is the worst of what is measured, by Sensibo\'s own limits', () => {
  assert.equal(airQualityLevel(pods.elements()), 2, 'Sensibo says Good, never Excellent');
  assert.equal(airQualityLevel({ ...pods.elements(), measurements: { pm25: 8, co2: 1800 } }), 3, 'CO2 1000–2000 is Moderate (Fair)');
  assert.equal(airQualityLevel(pods.pure()), 2);
  assert.equal(airQualityLevel(pods.air()), 0);
});

test('a command carries only what the chosen mode supports', () => {
  const pod = pods.air();
  const s = cleanState({ ...pod.acState, on: true, mode: 'fan', fanLevel: 'quiet', targetTemperature: 23 }, pod);
  assert.deepEqual(s, { on: true, mode: 'fan', fanLevel: 'low', swing: 'stopped', light: 'on' });
  const c = cleanState({ ...pod.acState, on: true, mode: 'cool', targetTemperature: 40 }, pod);
  assert.equal(c.targetTemperature, 30);
  assert.equal(c.temperatureUnit, 'C');
});

test('a device is named as the Sensibo app names it: the room, then what the device is', () => {
  const named = (room, productModel) => describePod({ ...pods.air(), productModel, room: { name: room } }).name;
  assert.equal(named('Living Door', 'skyplus'), 'Living Door AC');
  assert.equal(named('Living Door AC', 'skyplus'), 'Living Door AC', 'never twice');
  assert.equal(describePod({ ...pods.pure(), room: { name: 'Bed' } }).name, 'Bed Pure');
  assert.equal(describePod({ ...pods.elements(), room: { name: 'Bed' } }).name, 'Bed Elements');
});

test('each mode carries its own temperatures, step, speeds in the Sensibo app\'s order and swing; a toggling remote is noticed', () => {
  const c = describePod({ ...pods.air(), remote: { toggle: true } }).caps;
  assert.deepEqual(c.byMode.dry.fan, ['low', 'auto']);
  assert.deepEqual(c.byMode.cool.fan, ['quiet', 'low', 'medium', 'high', 'auto']);
  assert.equal(c.byMode.fan.temps, null);
  assert.equal(c.byMode.cool.temps.step, 1);
  assert.equal(c.toggle, true);
  assert.equal(describePod(pods.air()).caps.toggle, false);
});
