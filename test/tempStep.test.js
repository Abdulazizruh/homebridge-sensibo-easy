import assert from 'node:assert/strict';
import { test } from 'node:test';
import { matterStep, matterTemp, tempStep } from '../src/tempStep.js';

const whole = { min: 16, max: 30, unit: 'C', step: 1 };
const half = { min: 16, max: 30, unit: 'C', step: 0.5 };
const fahrenheit = { min: 16, max: 30, unit: 'F', step: 1 };

test('over Matter: whole degrees by default, half a degree only when chosen and the remote takes it', () => {
  assert.equal(matterStep(whole, {}), 1);
  assert.equal(matterStep(half, {}), 1);
  assert.equal(matterStep(half, { matterTempStep: 0.5 }), 0.5);
  assert.equal(matterStep(whole, { matterTempStep: 0.5 }), 1, 'never finer than the remote');
  assert.equal(matterStep(fahrenheit, {}), 0.5);
});

test('over Matter every tap moves the unit: up to the next step, down to the one below', () => {
  // Apple Home over Matter moves half a degree a tap.
  assert.equal(matterTemp(24.5, 24, whole, {}), 25);
  assert.equal(matterTemp(23.5, 24, whole, {}), 23, 'rounding would have sent 23.5 back to 24: the tap down did nothing');
  assert.equal(matterTemp(21.4, 23, whole, {}), 21);
  assert.equal(matterTemp(23.5, 24, half, {}), 23, 'a remote that takes halves still gets whole degrees by default');
  assert.equal(matterTemp(23.5, 24, half, { matterTempStep: 0.5 }), 23.5);
  assert.equal(matterTemp(23.7, null, whole, {}), 24, 'nothing to compare: the nearest');
  assert.equal(matterTemp(15.5, 16, whole, {}), 16, 'within the remote\'s range');
  assert.equal(matterTemp(30.5, 30, whole, {}), 30);
});

test('HomeKit keeps its own step: Matter\'s choice does not touch it', () => {
  assert.equal(tempStep(half, {}), 0.5);
  assert.equal(tempStep(half, { matterTempStep: 0.5 }), 0.5);
  assert.equal(tempStep(half, { tempStep: 1 }), 1);
  assert.equal(tempStep(whole, {}), 1);
});
