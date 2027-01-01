import test from 'node:test';
import assert from 'node:assert/strict';
import { DeckTransport } from '../src/engine/DeckTransport.ts';
function setup(state = 'running') {
  const live = new Set();
  const param = () => ({ value: 1, setValueAtTime() {}, setTargetAtTime() {}, cancelScheduledValues() {} });
  const sound = (channels, length, sampleRate) => { const data = new Float32Array(length); return { numberOfChannels: channels, length, sampleRate, duration: length / sampleRate, getChannelData: () => data }; };
  const context = { currentTime: 0, state, resume: async () => { context.state = 'running'; },
    createGain: () => ({ gain: param(), connect() {}, disconnect() {} }), createBuffer: sound,
    createBufferSource: () => { const s = { playbackRate: { value: 1, setValueAtTime(v) { this.value = v; } }, connect() {}, disconnect() {}, start() { live.add(s); }, stop() { live.delete(s); } }; return s; } };
  const deck = new DeckTransport(context, {});
  deck.load(sound(1, 40 * 8000, 8000));
  return { deck, context, live };
}
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);
test('two quick plays make one sound, and pause silences it', async () => {
  const { deck, live } = setup();
  await Promise.all([deck.play(), deck.play()]);
  assert.equal(live.size, 1); deck.pause(); assert.equal(live.size, 0);
});
test('pausing while the browser wakes the audio keeps the deck paused', async () => {
  const { deck, live } = setup('suspended');
  const playing = deck.play(); deck.pause(); await playing;
  assert.equal(deck.state, 'paused'); assert.equal(live.size, 0);
});
test('seeking past the end stops instead of starting over', async () => {
  const { deck } = setup(); let ended = 0; deck.onEnded(() => ended++);
  await deck.play(); deck.seek(99);
  assert.equal(deck.position, 40); assert.equal(deck.state, 'paused'); assert.equal(ended, 1);
});
test('jumping outside a loop leaves it, jumping inside keeps it', async () => {
  const { deck } = setup(); await deck.play(); deck.setLoop(5, 7);
  deck.seek(6); assert.equal(deck.looping, true); near(deck.position, 6);
  deck.seek(20); assert.equal(deck.looping, false); near(deck.position, 20);
});
test('changing loop speed does not restart the loop', async () => {
  const { deck, context } = setup(); await deck.play(); deck.setLoop(5, 9);
  context.currentTime = 1; deck.setLoopSpeed(2); near(deck.position, 6);
  context.currentTime = 1.5; near(deck.position, 7);
});
test('a repeating loop has no jump at its seam, at normal speed and with the pitch kept', () => {
  for (const [speed, mode] of [[1, 'vinyl'], [.8, 'preserve'], [1.25, 'preserve']]) {
    const { deck } = setup(), song = deck.buffer.getChannelData(0);
    for (let i = 0; i < song.length; i++) song[i] = Math.sin(2 * Math.PI * 220 * i / 8000) * .5;
    deck.setLoop(5, 5.4931, speed, mode);
    const loop = deck.loopBuffer.getChannelData(0); let biggest = 0;
    for (let i = 0; i < loop.length; i++) biggest = Math.max(biggest, Math.abs(loop[(i + 1) % loop.length] - loop[i]));
    assert.ok(biggest < .12, `${mode} ${speed}: step of ${biggest}`);
  }
});
