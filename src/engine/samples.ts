/** Mixes to mono and averages down to about 11-12 kHz. Skipping samples instead would fold treble into the bass. */
export function shrink(buffer: AudioBuffer): { samples: Float32Array; sampleRate: number } {
  const stride = Math.max(1, Math.floor(buffer.sampleRate / 11025));
  const samples = new Float32Array(Math.floor(buffer.length / stride));
  const channels = Math.min(2, buffer.numberOfChannels), scale = 1 / (stride * channels);
  for (let c = 0; c < channels; c++) {
    const data = buffer.getChannelData(c);
    for (let i = 0, k = 0; i < samples.length; i++) { let sum = 0; for (let j = 0; j < stride; j++) sum += data[k++]; samples[i] += sum * scale; }
  }
  return { samples, sampleRate: buffer.sampleRate / stride };
}
/** Volume correction that brings quiet and loud songs to a similar level. */
export function levelGain(samples: Float32Array, sampleRate: number): number {
  const size = Math.max(1, Math.round(sampleRate * .4)), blocks: number[] = [];
  let peak = 0;
  for (let from = 0; from + size <= samples.length; from += size) {
    let sum = 0;
    for (let i = from; i < from + size; i++) { const v = samples[i]; sum += v * v; if (v > peak) peak = v; else if (-v > peak) peak = -v; }
    blocks.push(Math.sqrt(sum / size));
  }
  // The louder parts decide, so a long quiet intro does not turn the chorus up.
  const loud = blocks.sort((a, b) => a - b)[Math.floor(blocks.length * .8)] ?? 0;
  if (loud < .002) return 1;
  return Math.max(.5, Math.min(4, .3 / loud, 1.6 / peak));
}
