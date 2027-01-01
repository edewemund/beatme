import test from 'node:test';
import assert from 'node:assert/strict';
import { estimateBpm } from '../src/engine/bpm.ts';
const rate = 11025;
function kicks(bpm, lead = 0, seconds = 60) {
  const beat = 60 / bpm, out = new Float32Array(rate * seconds);
  for (let i = 0; i < out.length; i++) {
    const t = i / rate - lead, p = t < 0 ? 1 : t % beat;
    out[i] = Math.sin(2 * Math.PI * 60 * p) * Math.exp(-p * 18) * .5;
  }
  return out;
}
for (const bpm of [84, 92.5, 100, 110, 120, 124, 128, 133, 140]) {
  test(`finds a steady ${bpm} BPM beat within 0.3 BPM`, () => {
    const found = estimateBpm(kicks(bpm), rate);
    assert.ok(found && Math.abs(found.bpm - bpm) < .3, `got ${found?.bpm}`);
  });
}
test('a fast 174 BPM beat is found at full or half speed', () => {
  const { bpm } = estimateBpm(kicks(174), rate);
  assert.ok(Math.min(Math.abs(bpm - 174), Math.abs(bpm - 87)) < .5, `got ${bpm}`);
});
test('the first beat is found after a quiet start', () => {
  const { bpm, firstBeat } = estimateBpm(kicks(120, .2), rate);
  const beat = 60 / bpm, off = (((firstBeat - .2) % beat) + beat) % beat;
  assert.ok(Math.min(off, beat - off) < .03, `off by ${off}`);
});
test('silence has no tempo', () => assert.equal(estimateBpm(new Float32Array(rate * 20), rate), null));
