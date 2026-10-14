import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sampleShot } from '../public/rig-model.mjs';

test('camera geometry and visible take readout sample the same bounded position', () => {
  assert.deepEqual(sampleShot(-1), { position: 0, time: 0, offset: 0, meters: 0 });
  assert.deepEqual(sampleShot(.5), { position: .5, time: 2.5, offset: 80, meters: 1.5 });
  assert.deepEqual(sampleShot(2), { position: 1, time: 5, offset: 160, meters: 3 });
});
