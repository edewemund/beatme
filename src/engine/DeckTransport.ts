import { clamp, positionAt } from './math.ts';

export type TransportState = 'idle' | 'paused' | 'playing';
/** Starting a little ahead lets the old and new sound swap at exactly the same moment. */
const LEAD = .01;
/** Every start and stop fades over a few milliseconds. Cutting a song off mid-wave makes a click. */
const FADE = .002;
/** BufferSource is one-shot; every play, pause, seek or cue rebuilds the source. */
export class DeckTransport {
  private buffer: AudioBuffer | null = null;
  private source: AudioBufferSourceNode | null = null;
  private envelope: GainNode | null = null;
  private offset = 0;
  private startedAt = 0;
  private rate = 1;
  private status: TransportState = 'idle';
  private token = 0;
  private loop: { start: number; end: number } | null = null;
  private loopSpeed = 1;
  private loopMode: "vinyl" | "preserve" = "vinyl";
  private loopBuffer: AudioBuffer | null = null;
  private playRequest = 0;
  private endedHandler?: () => void;
  private readonly context: AudioContext;
  private readonly output: AudioNode;
  constructor(context: AudioContext, output: AudioNode) { this.context = context; this.output = output; }
  get looping(): boolean { return this.loop !== null; }
  get state(): TransportState { return this.status; }
  get duration(): number { return this.buffer?.duration ?? 0; }
  get playbackRate(): number { return this.rate; }
  get position(): number {
    if (this.status !== 'playing') return this.offset;
    if (this.loop) {
      const elapsed = Math.max(0, this.context.currentTime - this.startedAt);
      const span = this.loop.end - this.loop.start;
      const effectiveRate = this.rate * this.loopSpeed;
      return this.loop.start + ((this.offset - this.loop.start + elapsed * effectiveRate) % span + span) % span;
    }
    return positionAt(this.offset, this.startedAt, this.context.currentTime, this.rate, this.duration);
  }
  onEnded(fn: () => void): void { this.endedHandler = fn; }
  load(buffer: AudioBuffer): void {
    this.playRequest++; this.stopSource(); this.buffer = buffer; this.loop = null; this.loopBuffer = null; this.loopSpeed = 1; this.offset = 0; this.status = 'paused';
  }
  async play(): Promise<void> {
    if (!this.buffer || this.status === 'playing') return;
    const request = ++this.playRequest;
    if (this.context.state !== 'running') {
      await this.context.resume();
      // Paused, replaced or already started while the browser was waking the audio up.
      if (request !== this.playRequest || !this.buffer) return;
    }
    this.startSource();
  }
  /** Synchronous, so a restart after a seek or loop change can never overlap another one. */
  private startSource(moving = false): void {
    if (!this.buffer) return;
    const now = this.context.currentTime, when = now + LEAD;
    this.stopSource(when);
    if (this.offset >= this.duration - 0.001) this.offset = 0;
    const source = this.context.createBufferSource(), envelope = this.context.createGain();
    const id = ++this.token, speed = this.speed;
    source.buffer = this.loop && this.loopBuffer ? this.loopBuffer : this.buffer;
    source.playbackRate.value = this.sourceRate;
    // While the song is already moving, it carries on during the lead time; a fresh start waits for it.
    this.startedAt = moving ? now : when;
    let begin = this.offset + (moving ? LEAD * speed : 0);
    if (this.loop && this.loopBuffer) {
      const span = this.loop.end - this.loop.start;
      source.loop = true;
      begin = ((begin - this.loop.start) % span + span) % span / span * this.loopBuffer.duration;
    }
    envelope.gain.value = 0;
    envelope.gain.setValueAtTime(0, when);
    envelope.gain.setTargetAtTime(1, when, FADE);
    source.connect(envelope); envelope.connect(this.output);
    source.onended = () => {
      if (this.token !== id || this.source !== source || this.status !== 'playing') return;
      this.offset = this.duration; this.status = 'paused'; this.source = null; this.envelope = null;
      source.disconnect(); envelope.disconnect(); this.endedHandler?.();
    };
    this.source = source; this.envelope = envelope; this.status = 'playing';
    source.start(when, begin);
  }
  /** How fast the song position moves. */
  private get speed(): number { return this.rate * (this.loop ? this.loopSpeed : 1); }
  /** A keep-pitch loop is already rendered at its new length, so only the tempo is left to apply. */
  private get sourceRate(): number { return this.rate * (this.loop && this.loopMode === 'vinyl' ? this.loopSpeed : 1); }
  pause(): void {
    this.playRequest++;
    if (this.status !== 'playing') return;
    this.offset = this.position; this.stopSource(); this.status = 'paused';
  }
  seek(seconds: number): void {
    if (!this.buffer) return;
    const wasPlaying = this.status === 'playing';
    const target = clamp(seconds, 0, this.duration);
    // Jumping outside a loop leaves the loop.
    if (this.loop && (target < this.loop.start || target >= this.loop.end)) { this.loop = null; this.loopBuffer = null; }
    this.offset = target; this.status = 'paused';
    if (!wasPlaying) return;
    if (target >= this.duration - 0.001) { this.stopSource(); this.endedHandler?.(); }
    else this.startSource(true);
  }
  /** Counts the position from now on, before the speed changes. */
  private rebase(): void { this.offset = this.position; this.startedAt = Math.max(this.startedAt, this.context.currentTime); }
  setRate(rate: number): void {
    const next = clamp(rate, 0.5, 2);
    if (this.status === 'playing') {
      this.rebase(); this.rate = next;
      this.source?.playbackRate.setValueAtTime(this.sourceRate, this.context.currentTime);
    }
    this.rate = next;
  }
  /** Native buffer looping runs on the audio rendering thread, not a 90 ms UI timer. */
  setLoop(start: number, end: number, speed = this.loopSpeed, mode: 'vinyl' | 'preserve' = this.loopMode, from = start): void {
    if (!this.buffer || end <= start || start < 0 || end > this.duration) return;
    const wasPlaying = this.status === 'playing';
    this.loop = {start, end}; this.loopSpeed = clamp(speed, .5, 2); this.loopMode = mode;
    const seamless = this.renderLoop(start, end);
    this.loopBuffer = mode === 'preserve' && this.loopSpeed !== 1 ? this.stretchLoop(seamless, this.loopSpeed) : seamless;
    this.offset = clamp(from, start, end);
    if (wasPlaying) this.startSource(true);
  }
  setLoopSpeed(speed: number, mode: 'vinyl' | 'preserve' = this.loopMode): void {
    const next = clamp(speed, .5, 2);
    if (this.loop && mode === 'vinyl' && this.loopMode === 'vinyl') {
      // Only the speed changes, so keep the running source instead of restarting the loop.
      if (this.status === 'playing') {
        this.rebase(); this.loopSpeed = next;
        this.source?.playbackRate.setValueAtTime(this.sourceRate, this.context.currentTime);
      }
      this.loopSpeed = next;
      return;
    }
    const position = this.position;
    if (this.loop) this.setLoop(this.loop.start, this.loop.end, next, mode, position);
    this.loopSpeed = next; this.loopMode = mode;
  }
  clearLoop(): void {
    if (!this.loop) return;
    const position = this.position;
    const wasPlaying = this.status === 'playing';
    this.loop = null; this.loopBuffer = null; this.offset = position;
    if (wasPlaying) this.startSource(true);
  }
  /** Copies the loop and blends its end into what comes just before its start, so it repeats without a click. */
  private renderLoop(start: number, end: number): AudioBuffer {
    const original = this.buffer!, sr = original.sampleRate, from = Math.round(start * sr);
    const length = Math.max(1, Math.min(original.length - from, Math.round((end - start) * sr)));
    const blend = Math.min(Math.round(sr * .006), from, Math.floor(length / 4));
    const output = this.context.createBuffer(original.numberOfChannels, length, sr);
    for (let c = 0; c < original.numberOfChannels; c++) {
      const input = original.getChannelData(c), out = output.getChannelData(c);
      out.set(input.subarray(from, from + length));
      for (let j = 0; j < blend; j++) {
        const mix = (j + 1) / (blend + 1), at = length - blend + j;
        out[at] = out[at] * (1 - mix) + input[from - blend + j] * mix;
      }
    }
    return output;
  }
  /**
   * Changes a loop's length but not its pitch: short overlapping slices, each moved a little so its waves
   * line up with the slice before it. Slices wrap around the end, so the result loops cleanly too.
   */
  private stretchLoop(loop: AudioBuffer, speed: number): AudioBuffer {
    const sr = loop.sampleRate, inputLength = loop.length, channels = loop.numberOfChannels;
    const outputLength = Math.max(1, Math.round(inputLength / speed));
    const output = this.context.createBuffer(channels, outputLength, sr);
    const slices = Math.max(2, Math.round(outputLength / Math.min(1024, outputLength / 2))), hop = outputLength / slices;
    const size = Math.min(outputLength, Math.round(hop * 2)), search = Math.min(Math.round(sr * .012), Math.floor(inputLength / 4));
    const guide = new Float32Array(inputLength), inputs: Float32Array[] = [], outs: Float32Array[] = [];
    for (let c = 0; c < channels; c++) { inputs.push(loop.getChannelData(c)); outs.push(output.getChannelData(c)); for (let i = 0; i < inputLength; i++) guide[i] += inputs[c][i]; }
    const wrap = (i: number) => ((i % inputLength) + inputLength) % inputLength;
    const weight = new Float32Array(outputLength);
    let previous = 0;
    for (let n = 0; n < slices; n++) {
      const dest = Math.round(n * hop), ideal = Math.round(n * hop * speed);
      let from = ideal;
      if (n > 0) {
        const natural = previous + Math.round(hop);
        const match = (shift: number, step: number) => {
          let sum = 0, power = 1e-9;
          for (let j = 0; j < hop; j += step) { const a = guide[wrap(ideal + shift + j)]; sum += a * guide[wrap(natural + j)]; power += a * a; }
          return sum / Math.sqrt(power);
        };
        let best = 0, top = -Infinity;
        for (let shift = -search; shift <= search; shift += 6) { const v = match(shift, 8); if (v > top) { top = v; best = shift; } }
        const coarse = best; top = -Infinity;
        for (let shift = coarse - 6; shift <= coarse + 6; shift++) { const v = match(shift, 4); if (v > top) { top = v; best = shift; } }
        from = ideal + best;
      }
      previous = from;
      for (let j = 0; j < size; j++) {
        const at = (dest + j) % outputLength, src = wrap(from + j), fade = .5 - .5 * Math.cos(2 * Math.PI * (j + .5) / size);
        for (let c = 0; c < channels; c++) outs[c][at] += inputs[c][src] * fade;
        weight[at] += fade;
      }
    }
    for (let c = 0; c < channels; c++) for (let j = 0; j < outputLength; j++) outs[c][j] /= Math.max(weight[j], .05);
    return output;
  }
  dispose(): void { this.playRequest++; this.stopSource(); this.buffer = null; this.loop = null; this.loopBuffer = null; this.offset = 0; this.status = 'idle'; }
  private stopSource(when = this.context.currentTime): void {
    this.token++;
    const source = this.source, envelope = this.envelope; this.source = null; this.envelope = null;
    if (!source || !envelope) return;
    envelope.gain.cancelScheduledValues(when);
    envelope.gain.setTargetAtTime(0, when, FADE);
    source.onended = () => { source.disconnect(); envelope.disconnect(); };
    try { source.stop(when + FADE * 8); } catch { /* already stopped */ }
  }
}
