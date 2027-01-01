import { clamp, positionAt } from './math.ts';

export type TransportState = 'idle' | 'paused' | 'playing';
/** BufferSource is one-shot; every play, pause, seek or cue rebuilds the source. */
export class DeckTransport {
  private buffer: AudioBuffer | null = null;
  private source: AudioBufferSourceNode | null = null;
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
  private startSource(): void {
    if (!this.buffer) return;
    this.stopSource();
    if (this.offset >= this.duration - 0.001) this.offset = 0;
    const source = this.context.createBufferSource();
    const id = ++this.token;
    source.buffer = this.loopMode === 'preserve' && this.loopBuffer ? this.loopBuffer : this.buffer;
    source.playbackRate.value = this.loop && this.loopMode === 'vinyl' ? this.rate * this.loopSpeed : this.rate;
    if (this.loop) {
      source.loop = true;
      source.loopStart = this.loopMode === 'preserve' && this.loopBuffer ? 0 : this.loop.start;
      source.loopEnd = this.loopMode === 'preserve' && this.loopBuffer ? this.loopBuffer.duration : this.loop.end;
    }
    source.connect(this.output);
    source.onended = () => {
      if (this.token !== id || this.source !== source || this.status !== 'playing') return;
      this.offset = this.duration; this.status = 'paused'; this.source = null;
      source.disconnect(); this.endedHandler?.();
    };
    this.source = source; this.startedAt = this.context.currentTime;
    this.status = 'playing';
    const initialOffset = this.loop && this.loopMode === 'preserve' && this.loopBuffer
      ? Math.max(0, Math.min(this.loopBuffer.duration - 0.001, (this.offset - this.loop.start) / this.loopSpeed))
      : this.offset;
    source.start(0, initialOffset);
  }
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
    this.stopSource(); this.offset = target; this.status = 'paused';
    if (!wasPlaying) return;
    if (target >= this.duration - 0.001) this.endedHandler?.();
    else this.startSource();
  }
  setRate(rate: number): void {
    const next = clamp(rate, 0.5, 2);
    if (this.status === 'playing') {
      this.offset = this.position; this.startedAt = this.context.currentTime;
      if (this.source) this.source.playbackRate.setValueAtTime(next * (this.loop && this.loopMode === "vinyl" ? this.loopSpeed : 1), this.context.currentTime);
    }
    this.rate = next;
  }
  /** Native buffer looping runs on the audio rendering thread, not a 90 ms UI timer. */
  setLoop(start: number, end: number, speed = this.loopSpeed, mode: 'vinyl' | 'preserve' = this.loopMode, from = start): void {
    if (!this.buffer || end <= start || start < 0 || end > this.duration) return;
    const wasPlaying = this.status === 'playing';
    this.stopSource();
    this.loop = {start, end}; this.loopSpeed = clamp(speed, .5, 2); this.loopMode = mode;
    this.loopBuffer = mode === 'preserve' ? this.renderPreservedLoop(start, end, this.loopSpeed) : null;
    this.offset = clamp(from, start, end); this.status = 'paused';
    if (wasPlaying) this.startSource();
  }
  setLoopSpeed(speed: number, mode: 'vinyl' | 'preserve' = this.loopMode): void {
    const next = clamp(speed, .5, 2);
    if (this.loop && mode === 'vinyl' && this.loopMode === 'vinyl') {
      // Only the speed changes, so keep the running source instead of restarting the loop.
      if (this.status === 'playing') {
        this.offset = this.position; this.startedAt = this.context.currentTime;
        this.source?.playbackRate.setValueAtTime(this.rate * next, this.context.currentTime);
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
    this.stopSource(); this.loop = null; this.loopBuffer = null;
    this.offset = position; this.status = 'paused';
    if (wasPlaying) this.startSource();
  }
  /** Experimental granular overlap-add. Pitch is approximately preserved; short tonal loops can sound grainy. */
  private renderPreservedLoop(start: number, end: number, speed: number): AudioBuffer {
    const original = this.buffer!;
    const sr = original.sampleRate;
    const inputLength = Math.max(1, Math.round((end - start) * sr));
    const outputLength = Math.max(1, Math.round(inputLength / speed));
    const output = this.context.createBuffer(original.numberOfChannels, outputLength, sr);
    const grain = Math.min(2048, Math.max(128, Math.floor(inputLength / 3)));
    const hop = Math.max(32, Math.floor(grain / 4));
    const startSample = Math.floor(start * sr);
    for (let c = 0; c < original.numberOfChannels; c++) {
      const input = original.getChannelData(c);
      const out = output.getChannelData(c);
      const weight = new Float32Array(outputLength);
      for (let dest = -grain; dest < outputLength + grain; dest += hop) {
        const sourceCentre = Math.floor(dest * speed);
        for (let j = 0; j < grain; j++) {
          const dst = dest + j;
          if (dst < 0 || dst >= outputLength) continue;
          const src = ((sourceCentre + j) % inputLength + inputLength) % inputLength;
          const window = .5 - .5 * Math.cos(2 * Math.PI * j / Math.max(1, grain - 1));
          out[dst] += input[startSample + src] * window;
          weight[dst] += window;
        }
      }
      for (let j = 0; j < outputLength; j++) out[j] /= Math.max(weight[j], .00001);
      // A short edge taper reduces clicks when repeating the rendered buffer.
      const taper = Math.min(Math.floor(sr * .003), Math.floor(outputLength / 8));
      for (let j = 0; j < taper; j++) {
        const mix = j / Math.max(1, taper);
        const a = out[j], b = out[outputLength - taper + j];
        out[j] = a * mix + b * (1 - mix);
        out[outputLength - taper + j] = b * mix + a * (1 - mix);
      }
    }
    return output;
  }
  dispose(): void { this.playRequest++; this.stopSource(); this.buffer = null; this.loop = null; this.loopBuffer = null; this.offset = 0; this.status = 'idle'; }
  private stopSource(): void {
    this.token++;
    const source = this.source; this.source = null;
    if (source) { source.onended = null; try { source.stop(); } catch { /* already stopped */ } source.disconnect(); }
  }
}
