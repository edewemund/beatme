/** Offline tempo and beat finder. Everything here is an estimate, not a perfect beat grid. */
export interface BeatAnalysis { bpm: number; confidence: number; firstBeat: number; interval: number; /** Every beat that was found, so songs played without a metronome can still be matched. */ beats?: number[]; /** True when the tempo stays the same all through the song. */ steady?: boolean }

const FFT = 512, HALF = FFT / 2, BANDS = 24;

/** In-place radix-2 FFT; only the tables are kept between calls. */
function makeFft(size: number) {
  const cos = new Float32Array(size / 2), sin = new Float32Array(size / 2), reverse = new Uint16Array(size);
  for (let i = 0; i < size / 2; i++) { cos[i] = Math.cos(2 * Math.PI * i / size); sin[i] = Math.sin(2 * Math.PI * i / size); }
  const bits = Math.log2(size);
  for (let i = 0; i < size; i++) { let r = 0; for (let b = 0; b < bits; b++) if (i & (1 << b)) r |= 1 << (bits - 1 - b); reverse[i] = r; }
  return (re: Float32Array, im: Float32Array) => {
    for (let i = 0; i < size; i++) { const j = reverse[i]; if (j > i) { const t = re[i]; re[i] = re[j]; re[j] = t; const u = im[i]; im[i] = im[j]; im[j] = u; } }
    for (let span = 1; span < size; span *= 2) {
      const stride = size / (span * 2);
      for (let start = 0; start < size; start += span * 2) for (let k = 0; k < span; k++) {
        const c = cos[k * stride], s = -sin[k * stride], a = start + k, b = a + span;
        const x = re[b] * c - im[b] * s, y = re[b] * s + im[b] * c;
        re[b] = re[a] - x; im[b] = im[a] - y; re[a] += x; im[a] += y;
      }
    }
  };
}

/** How much louder each frequency band gets, frame by frame. Hearing is logarithmic, so the levels are too. */
function onsets(samples: Float32Array, sampleRate: number, hop: number) {
  const frames = Math.max(0, Math.floor(samples.length / hop));
  const fft = makeFft(FFT), re = new Float32Array(FFT), im = new Float32Array(FFT), window = new Float32Array(FFT);
  for (let i = 0; i < FFT; i++) window[i] = .5 - .5 * Math.cos(2 * Math.PI * i / FFT);
  const top = Math.min(5000, sampleRate / 2), edges: number[] = [];
  const mel = (f: number) => Math.log(1 + f / 700), hz = (m: number) => 700 * (Math.exp(m) - 1);
  for (let b = 0; b <= BANDS; b++) edges.push(Math.max(b + 1, Math.round(hz(mel(30) + (mel(top) - mel(30)) * b / BANDS) * FFT / sampleRate)));
  const flux = new Float32Array(frames), levels = new Float32Array(frames * BANDS);
  let peak = 0;
  for (let i = 0; i < samples.length; i += 7) peak = Math.max(peak, Math.abs(samples[i]));
  const gain = peak > 0 ? 1 / peak : 0;
  for (let f = 0; f < frames; f++) {
    const start = f * hop - HALF;
    for (let i = 0; i < FFT; i++) { re[i] = (samples[start + i] ?? 0) * window[i] * gain; im[i] = 0; }
    fft(re, im);
    for (let b = 0; b < BANDS; b++) {
      let sum = 0;
      const to = Math.min(HALF, Math.max(edges[b] + 1, edges[b + 1]));
      for (let k = edges[b]; k < to; k++) sum += re[k] * re[k] + im[k] * im[k];
      const level = Math.log(1 + 20 * Math.sqrt(sum / (to - edges[b])));
      levels[f * BANDS + b] = level;
      if (f >= 2) { const rise = Math.max(0, level - levels[(f - 2) * BANDS + b]); flux[f] += rise; }
    }
  }
  return { flux, frames, peak };
}

/** Removes the slow swell of the music and evens out quiet and loud parts. */
function flatten(flux: Float32Array, radius: number): Float32Array {
  const n = flux.length, sum = new Float64Array(n + 1), square = new Float64Array(n + 1), out = new Float32Array(n);
  for (let i = 0; i < n; i++) { sum[i + 1] = sum[i] + flux[i]; square[i + 1] = square[i] + flux[i] * flux[i]; }
  const overall = Math.sqrt(square[n] / Math.max(1, n));
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - radius), b = Math.min(n, i + radius + 1), mean = (sum[b] - sum[a]) / (b - a);
    const spread = Math.sqrt(Math.max(0, (square[b] - square[a]) / (b - a) - mean * mean));
    out[i] = Math.max(0, flux[i] - mean) / (spread + overall * .25 + 1e-9);
  }
  return out;
}

export function estimateBpm(samples: Float32Array, sampleRate: number): BeatAnalysis | null {
  if (sampleRate <= 0 || samples.length < sampleRate * 8) return null;
  const hop = Math.max(1, Math.round(sampleRate / 100)), fps = sampleRate / hop;
  const { flux, frames, peak } = onsets(samples, sampleRate, hop);
  if (peak < .001) return null;
  const onset = flatten(flux, Math.round(fps * .6));
  // Similarity between the song and itself, shifted. Averaged over 12 s pieces so a tempo that wanders still shows.
  const maxLag = Math.ceil(fps * 60 / 60 * 4) + 2, acf = new Float32Array(maxLag + 1);
  const piece = Math.round(fps * 12), step = Math.round(piece / 2);
  for (let from = 0; from + piece / 2 <= frames; from += step) {
    const to = Math.min(frames, from + piece); let energy = 1e-6;
    for (let i = from; i < to; i++) energy += onset[i] * onset[i];
    for (let lag = 1; lag <= maxLag; lag++) { let sum = 0; for (let i = from + lag; i < to; i++) sum += onset[i] * onset[i - lag]; acf[lag] += sum / energy * (to - from) / Math.max(1, to - from - lag); }
    acf[0] += 1;
  }
  let floor = 0; for (let lag = 20; lag <= maxLag; lag++) floor += acf[lag]; floor /= maxLag - 19;
  const at = (lag: number) => { const i = Math.floor(lag), f = lag - i; return i + 1 > maxLag ? 0 : (acf[i] * (1 - f) + acf[i + 1] * f - floor) / acf[0]; };
  const scores: { bpm: number; score: number }[] = [];
  for (let bpm = 62; bpm <= 185; bpm += .25) {
    const lag = fps * 60 / bpm;
    // A real beat also repeats after 2 and 4 beats. People hear most music close to 120.
    const comb = (at(lag) + at(lag * 2) * .8 + at(lag * 4) * .8) / 2.6;
    const octaves = Math.log2(bpm / 120);
    scores.push({ bpm, score: comb * Math.exp(-.5 * (octaves / .6) ** 2) });
  }
  const best = scores.reduce((a, b) => b.score > a.score ? b : a);
  if (best.score <= .004) return null;

  // Walk through the song and pick the beats that are both strong and evenly spaced (dynamic programming).
  const period = fps * 60 / best.bpm, total = new Float32Array(frames), previous = new Int32Array(frames).fill(-1);
  const near = Math.round(period * .6), far = Math.round(period * 1.6), cost = new Float32Array(far + 1);
  for (let d = near; d <= far; d++) cost[d] = 60 * Math.log(d / period) ** 2;
  for (let i = 0; i < frames; i++) {
    let top = 0;
    for (let d = near; d <= far && d <= i; d++) { const v = total[i - d] - cost[d]; if (v > top) { top = v; previous[i] = i - d; } }
    total[i] = onset[i] + top;
  }
  let last = Math.max(0, frames - Math.round(period));
  for (let i = last; i < frames; i++) if (total[i] > total[last]) last = i;
  const beats: number[] = [];
  for (let i = last; i >= 0; i = previous[i]) {
    // Between two frames: lean towards the stronger neighbour.
    const a = onset[i - 1] ?? 0, b = onset[i], c = onset[i + 1] ?? 0, sum = a + b + c;
    beats.push(Math.max(0, (i + (sum > 0 ? (c - a) / sum : 0) + SHIFT) / fps));
  }
  beats.reverse();
  // The real tempo, from how long 32 beats take in the middle of the pack.
  const span = Math.min(32, beats.length - 1), lengths: number[] = [];
  for (let i = 0; i + span < beats.length; i++) lengths.push((beats[i + span] - beats[i]) / span);
  lengths.sort((a, b) => a - b);
  const interval = lengths.length ? lengths[Math.floor(lengths.length / 2)] : 60 / best.bpm;
  const steady = lengths.filter(length => Math.abs(length / interval - 1) < .004).length > lengths.length * .4;
  return {
    steady, bpm: Math.round(6000 / interval) / 100, interval, firstBeat: beats[0] ?? 0, beats,
    confidence: Math.max(0, Math.min(1, best.score * 4.5)),
  };
}
/** The onset of a hit shows up slightly before its frame centre. */
const SHIFT = .5;

/** Below this the beat is a guess: SYNC and Auto-DJ do not rely on it. */
export const CLEAR_BEAT = .12;

/** The beat nearest to a moment and the beat length around it, fitted over the 16 beats either side. */
export function beatNear(analysis: BeatAnalysis, seconds: number, bpm: number): { beat: number; interval: number } {
  const interval = 60 / bpm, beats = analysis.beats ?? [];
  const corrected = Math.abs(bpm / analysis.bpm - 1) > .01;
  let low = 0, high = beats.length;
  while (low < high) { const mid = (low + high) >> 1; if (beats[mid] < seconds) low = mid + 1; else high = mid; }
  const around = beats.slice(Math.max(0, low - 16), low + 16);
  if (around.length < 8) { const beat = analysis.firstBeat; return { beat: beat + Math.round((seconds - beat) / interval) * interval, interval }; }
  const middle = (around.length - 1) / 2, mean = around.reduce((a, b) => a + b, 0) / around.length;
  let top = 0, bottom = 0;
  around.forEach((t, i) => { top += (i - middle) * (t - mean); bottom += (i - middle) ** 2; });
  // Steady songs keep the exact song tempo, so a quiet intro cannot mislead it. Others use the tempo around this moment.
  const slope = top / bottom, off = Math.abs(slope / analysis.interval - 1), length = !analysis.steady && off > .004 && off < .06 ? slope : analysis.interval;
  // Average where the beat falls, as a circle, so one stray beat does not pull it.
  let x = 0, y = 0;
  for (const t of around) { const angle = 2 * Math.PI * (t - seconds) / length; x += Math.cos(angle); y += Math.sin(angle); }
  // A hand-typed BPM sets the beat length; the found beats still say where the beat falls.
  return { beat: seconds + Math.atan2(y, x) / (2 * Math.PI) * length, interval: corrected ? interval : length };
}
