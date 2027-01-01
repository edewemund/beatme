import test from 'node:test';
import assert from 'node:assert/strict';
import { beatNear, estimateBpm } from '../src/engine/bpm.ts';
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
test('a song that speeds up is matched to its tempo at that moment', () => {
  // 96 to 104 BPM over 90 seconds, like a band without a metronome.
  const out = new Float32Array(rate * 90), beats = [];
  for (let t = .3; t < 90; t += 60 / (96 + 8 * t / 90)) beats.push(t);
  for (const t of beats) for (let i = 0; i < rate * .2; i++) { const at = Math.round(t * rate) + i; if (at < out.length) out[at] += Math.sin(2 * Math.PI * 60 * i / rate) * Math.exp(-i / rate * 18) * .5; }
  const found = estimateBpm(out, rate);
  assert.equal(found.steady, false); assert.equal(estimateBpm(kicks(120), rate).steady, true);
  for (const second of [15, 45, 75]) {
    const { beat, interval } = beatNear(found, second, found.bpm);
    const off = Math.min(...beats.map(t => Math.abs(t - beat))), real = 96 + 8 * second / 90;
    assert.ok(off < .03, `beat off by ${off} at ${second}s`);
    assert.ok(Math.abs(60 / interval - real) < 1, `${60 / interval} instead of ${real}`);
  }
});
test('a typed BPM keeps the beat where the music has it', () => {
  const found = estimateBpm(kicks(120, .2), rate), { beat, interval } = beatNear(found, 30, 60);
  assert.equal(interval, 1); const off = ((beat - .2) % .5 + .5) % .5; assert.ok(Math.min(off, .5 - off) < .03, `off by ${off}`);
});
