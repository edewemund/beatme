import { DeckTransport } from './DeckTransport.ts';
import { clamp, crossfaderGains } from './math.ts';
import { beatNear, CLEAR_BEAT } from './bpm.ts';
import type { BeatAnalysis } from './bpm.ts';
import { levelGain, shrink } from './samples.ts';

export type DeckId = 'A' | 'B';
export interface DeckInfo { id: number; name: string; duration: number; warning?: string; peaks: number[]; analysis?: BeatAnalysis | null; manualBpm?: number; }
export class AudioEngine {
  readonly context: AudioContext;
  readonly decks: Record<DeckId, DeckTransport>;
  /** Evens out quiet and loud songs before the faders. */
  private readonly level: Record<DeckId, GainNode>;
  private readonly channel: Record<DeckId, GainNode>;
  private readonly fade: Record<DeckId, GainNode>;
  private readonly master: GainNode;
  private readonly eq: Record<DeckId, Record<'low'|'mid'|'high', BiquadFilterNode>>;
  /** Separate low-pass and high-pass nodes: switching one node's type while it sweeps mutes the deck. */
  private readonly lowpass: Record<DeckId, BiquadFilterNode>;
  private readonly highpass: Record<DeckId, BiquadFilterNode>;
  private readonly eqValues: Record<DeckId, Record<'low'|'mid'|'high', number>> = {A:{low:0,mid:0,high:0},B:{low:0,mid:0,high:0}};
  private readonly filterValues: Record<DeckId,number> = {A:0,B:0};
  private readonly loops: Record<DeckId,{start:number;end:number;beats:number}|null> = {A:null,B:null};
  private readonly loopSpeed: Record<DeckId, number> = {A:1,B:1};
  private readonly loopMode: Record<DeckId,'vinyl'|'preserve'> = {A:'vinyl',B:'vinyl'};
  private readonly cues: Record<DeckId,Array<number|null>> = {A:[null,null,null,null],B:[null,null,null,null]};
  private readonly info: Partial<Record<DeckId, DeckInfo>> = {};
  private readonly listeners = new Set<() => void>();
  /** Decks that were matched to the other one and should line up again when they start. */
  private readonly synced: Record<DeckId, boolean> = {A:false,B:false};
  private x = 0.5;
  private readonly analysisTokens: Record<DeckId,number> = {A:0,B:0};
  private readonly loadRequests: Record<DeckId,number> = {A:0,B:0};
  private readonly volume: Record<DeckId, number> = { A: 0.85, B: 0.85 };
  constructor() {
    // 'interactive' asks for the smallest buffer, which crackles when a laptop is busy.
    this.context = new AudioContext({ latencyHint: 'balanced' });
    this.level = { A: this.context.createGain(), B: this.context.createGain() };
    this.channel = { A: this.context.createGain(), B: this.context.createGain() };
    this.fade = { A: this.context.createGain(), B: this.context.createGain() };
    this.master = this.context.createGain();
    const makeEq = () => ({low:this.context.createBiquadFilter(),mid:this.context.createBiquadFilter(),high:this.context.createBiquadFilter()});
    this.eq = {A:makeEq(),B:makeEq()};
    this.lowpass = {A:this.context.createBiquadFilter(),B:this.context.createBiquadFilter()};
    this.highpass = {A:this.context.createBiquadFilter(),B:this.context.createBiquadFilter()};
    // Headroom for two decks; the limiter below catches what still goes over.
    this.master.gain.value = 0.7;
    for (const id of ['A','B'] as DeckId[]) {
      const e=this.eq[id];
      e.low.type='lowshelf';e.low.frequency.value=250;
      e.mid.type='peaking';e.mid.frequency.value=1100;e.mid.Q.value=0.8;
      e.high.type='highshelf';e.high.frequency.value=4000;
      this.lowpass[id].type='lowpass';this.lowpass[id].frequency.value=20000;this.lowpass[id].Q.value=0.7;
      this.highpass[id].type='highpass';this.highpass[id].frequency.value=10;this.highpass[id].Q.value=0.7;
      this.level[id].connect(this.channel[id]);this.channel[id].connect(e.low);e.low.connect(e.mid);e.mid.connect(e.high);
      e.high.connect(this.lowpass[id]);this.lowpass[id].connect(this.highpass[id]);this.highpass[id].connect(this.fade[id]);this.fade[id].connect(this.master);
      this.channel[id].gain.value = this.volume[id];
    }
    this.connectLimiter();
    this.decks = { A: new DeckTransport(this.context, this.level.A), B: new DeckTransport(this.context, this.level.B) };
    this.setCrossfader(0.5);
    for (const id of ['A','B'] as DeckId[]) this.decks[id].onEnded(() => this.emit());
  }
  /** Turns loud peaks down smoothly, then rounds off anything left, so boosts never crackle. */
  private connectLimiter(): void {
    const limiter = this.context.createDynamicsCompressor();
    limiter.threshold.value = -3; limiter.knee.value = 0; limiter.ratio.value = 20;
    limiter.attack.value = .002; limiter.release.value = .15;
    // Browsers add make-up gain to a compressor; take it out so normal music keeps its level.
    const trim = this.context.createGain(); trim.gain.value = Math.pow(10, -(3 - 3 / 20) * .6 / 20) / 2;
    const round = this.context.createWaveShaper(), curve = new Float32Array(4097);
    for (let i = 0; i < curve.length; i++) {
      const x = (i / 2048 - 1) * 2, size = Math.abs(x);
      curve[i] = size <= .8 ? x : Math.sign(x) * (.8 + .19 * Math.tanh((size - .8) / .19));
    }
    round.curve = curve; round.oversample = '2x';
    this.master.connect(limiter); limiter.connect(trim); trim.connect(round); round.connect(this.context.destination);
  }
  subscribe(fn: () => void): () => void { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; }
  private emit(): void { for (const fn of this.listeners) fn(); }
  get crossfader(): number { return this.x; }
  getInfo(id: DeckId): DeckInfo | undefined { return this.info[id]; }
  getVolume(id: DeckId): number { return this.volume[id]; }
  async unlock(): Promise<void> { await this.context.resume(); this.emit(); }
  setCrossfader(position: number, glide = 0.012): void {
    this.x = clamp(position);
    const [a,b] = crossfaderGains(this.x);
    const now = this.context.currentTime;
    for (const [id, gain] of [['A',a],['B',b]] as const) {
      this.fade[id].gain.setTargetAtTime(gain, now, glide);
    }
    this.emit();
  }
  setVolume(id: DeckId, value: number): void {
    this.volume[id] = clamp(value);
    this.channel[id].gain.setTargetAtTime(this.volume[id], this.context.currentTime, 0.012);
    this.emit();
  }
  getEq(id:DeckId,band:'low'|'mid'|'high'):number {return this.eqValues[id][band];}
  setEq(id:DeckId,band:'low'|'mid'|'high',db:number):void {
    const v=clamp(db,-12,12);this.eqValues[id][band]=v;
    this.eq[id][band].gain.setTargetAtTime(v,this.context.currentTime,0.015);this.emit();
  }
  getFilter(id:DeckId):number{return this.filterValues[id];}
  /** Bipolar DJ filter: negative = low-pass, positive = high-pass, zero = bypass-like. */
  setFilter(id:DeckId,value:number):void {
    const v=clamp(value,-1,1);this.filterValues[id]=v;
    const now=this.context.currentTime;
    this.lowpass[id].frequency.setTargetAtTime(v<-.01?20000*Math.pow(400,v):20000,now,.018);
    this.highpass[id].frequency.setTargetAtTime(v>.01?20*Math.pow(500,v):10,now,.018);
    this.emit();
  }
  getLoop(id:DeckId):{start:number;end:number;beats:number}|null{return this.decks[id].looping?this.loops[id]:null;}
  getLoopSpeed(id:DeckId):number{return this.loopSpeed[id];}
  getLoopMode(id:DeckId):'vinyl'|'preserve'{return this.loopMode[id];}
  setLoopSpeed(id:DeckId,speed:number):void{
    this.loopSpeed[id]=clamp(speed,.5,2);
    this.decks[id].setLoopSpeed(this.loopSpeed[id],this.loopMode[id]);this.emit();
  }
  setLoopMode(id:DeckId,mode:'vinyl'|'preserve'):void{
    this.loopMode[id]=mode;this.decks[id].setLoopSpeed(this.loopSpeed[id],mode);this.emit();
  }
  setLoop(id:DeckId,beats:number):string {
    const deck=this.decks[id];if(!this.info[id])return 'Load a track first.';
    const bpm=this.getBpm(id);
    if(!bpm)return 'Wait for BPM analysis or enter BPM manually before setting a beat loop.';
    // BPM is measured in source-time. Playback rate is applied by the transport.
    const start=deck.position, analysis=this.info[id]!.analysis;
    const duration=beats*(analysis?beatNear(analysis,start,bpm).interval:60/bpm);
const end=Math.min(deck.duration,start+duration);
    if(end-start < .008 || end-start < duration*.8)return 'Not enough track remaining to create a loop.';
    this.loops[id]={start,end,beats};
    deck.setLoop(start,end,this.loopSpeed[id],this.loopMode[id]);
    this.emit();return `${beats}-beat loop set on Deck ${id}.`;
  }
  toggleBeatLoop(id:DeckId,beats:number):string {
    if(this.getLoop(id)?.beats===beats){this.clearLoop(id);return `${beats}-beat loop off on Deck ${id}.`;}
    return this.setLoop(id,beats);
  }
  clearLoop(id:DeckId):void{this.decks[id].clearLoop();this.loops[id]=null;this.emit();}
  /** Kept for backwards compatibility; looping now runs on the audio thread. */
  tickLoops():void {}
  getCue(id:DeckId,index:number):number|null{return this.cues[id][index]??null;}
  setHotCue(id:DeckId,index:number):void{if(!this.info[id]||index<0||index>3)return;this.cues[id][index]=this.decks[id].position;this.emit();}
  jumpHotCue(id:DeckId,index:number):void{const pos=this.getCue(id,index);if(pos!==null)this.decks[id].seek(pos);this.emit();}
  clearHotCue(id:DeckId,index:number):void{if(index<0||index>3)return;this.cues[id][index]=null;this.emit();}
  getBpm(id: DeckId): number | null { const i=this.info[id]; return i?.manualBpm ?? i?.analysis?.bpm ?? null; }
  getEffectiveBpm(id: DeckId): number | null { const bpm=this.getBpm(id); return bpm ? bpm*this.decks[id].playbackRate : null; }
  /** Use a beat grid that was already worked out, e.g. by the Auto-DJ queue. */
  setAnalysis(id: DeckId, analysis: BeatAnalysis): void { const i=this.info[id]; if(i){i.analysis=analysis;this.emit();} }
  clearManualBpm(id: DeckId): void { const i=this.info[id]; if(i){delete i.manualBpm;this.emit();} }
  setManualBpm(id: DeckId, bpm: number): void {
    if (!this.info[id] || !Number.isFinite(bpm) || bpm < 40 || bpm > 240) return;
    this.info[id]!.manualBpm=bpm; this.emit();
  }
  setTempo(id: DeckId, percent: number): void {
    this.synced[id]=false;this.decks[id].setRate(1+clamp(percent,-20,20)/100); this.emit();
  }
  /** Starts a deck. One that was matched with SYNC lines its beat up again, whenever you press Play. */
  async play(id: DeckId): Promise<void> {
    const other: DeckId = id === 'A' ? 'B' : 'A';
    await this.decks[id].play();
    if (this.decks[id].state === 'playing' && this.decks[other].state === 'playing' && (this.synced[id] || this.synced[other])) this.alignBeat(id, other);
    this.emit();
  }
  /** False when the tempo of a song is only a guess and was not typed in by hand. */
  hasClearBeat(id: DeckId): boolean { const i = this.info[id]; return !!i && (i.manualBpm !== undefined || (i.analysis?.confidence ?? 0) >= CLEAR_BEAT); }
  private beatAt(id: DeckId): { beat: number; interval: number } {
    const position = this.decks[id].position, bpm = this.getBpm(id)!, analysis = this.info[id]?.analysis;
    return analysis ? beatNear(analysis, position, bpm) : { beat: 0, interval: 60 / bpm };
  }
  /** 87 BPM fits 174 BPM: count every second beat when that is the closer match. */
  private tempoFactor(target: number, reference: number): number {
    return [1,2,.5].reduce((best,f)=>Math.abs(Math.log(reference*f/target))<Math.abs(Math.log(reference*best/target))-1e-9?f:best,1);
  }
  /** Moves the target by less than a beat so both decks hit together. */
  private alignBeat(target: DeckId, reference: DeckId): void {
    const a=this.beatAt(reference), b=this.beatAt(target), deck=this.decks[target];
    const factor=this.tempoFactor(60/b.interval*deck.playbackRate,60/a.interval*this.decks[reference].playbackRate);
    const beats=(this.decks[reference].position-a.beat)/(a.interval/factor);
    const phase=(beats-Math.floor(beats))*b.interval;
    let goal=b.beat+phase+Math.round((deck.position-b.beat-phase)/b.interval)*b.interval;
    if(goal<0) goal+=b.interval;
    deck.seek(goal);
  }
  syncTo(target: DeckId, reference: DeckId): string {
    if(!this.info[target] || !this.info[reference]) return 'Load a song on both decks first.';
    for(const id of [target,reference]) {
      if(this.info[id]!.analysis===undefined && !this.info[id]!.manualBpm) return `Still finding the beat on Deck ${id}. Try again in a moment.`;
      if(!this.hasClearBeat(id)) return `Deck ${id} has no clear beat to match. Type its BPM under "Correct BPM" first.`;
    }
    const a=this.beatAt(reference), b=this.beatAt(target);
    const wanted=60/a.interval*this.decks[reference].playbackRate, own=60/b.interval;
    const factor=this.tempoFactor(own,wanted), rate=wanted*factor/own;
    if(rate < 0.8 || rate > 1.2) return 'These songs are more than 20% apart in tempo. Correct the BPM or choose closer songs.';
    this.decks[target].setRate(rate);
    this.alignBeat(target,reference);
    this.synced[target]=true;this.synced[reference]=false;
    this.emit();
    const shift=Math.abs(rate-1)>.06?' The pitch changes noticeably at this much tempo change.':'';
    return `Deck ${target} matched to Deck ${reference} at ${(wanted*factor).toFixed(1)} BPM.${shift}`;
  }
  /** Resolves to false if a newer track was picked for this deck, or it was cleared, while this one was decoding. */
  async load(id: DeckId, file: File): Promise<boolean> {
    if (!/\.(mp3|wav|ogg|m4a|aac|flac)$/i.test(file.name) && !file.type.startsWith('audio/')) {
      throw new Error('Choose an audio file (MP3, WAV, OGG, AAC, M4A or supported FLAC).');
    }
    if (file.size > 350 * 1024 * 1024) throw new Error('File exceeds the 350 MB safety limit.');
    const request=++this.loadRequests[id];
    const bytes = await file.arrayBuffer();
    let buffer: AudioBuffer;
    try { buffer = await this.context.decodeAudioData(bytes); }
    catch { throw new Error('This browser could not read that file. Try an MP3 or WAV.'); }
    if (request!==this.loadRequests[id]) return false;
    if (buffer.duration > 600) throw new Error('Tracks can be up to 10 minutes long.');
    // Prevent replacing the current deck until the new file is fully decoded and validated.
    const token=++this.analysisTokens[id];
    this.synced.A=false;this.synced.B=false;
    this.decks[id].setRate(1);
    this.clearLoop(id);this.cues[id]=[null,null,null,null];
    this.decks[id].load(buffer);
    this.info[id] = { id: token, name: file.name, duration: buffer.duration,
      warning: buffer.duration > 480 ? 'Long track: higher memory usage.' : undefined,
      peaks: calculatePeaks(buffer) };
    this.emit();
    const small=shrink(buffer);
    this.level[id].gain.setValueAtTime(levelGain(small.samples,small.sampleRate),this.context.currentTime+.03);
    // Hand a small copy to a worker, so finding the beat does not freeze the page.
    const worker=new Worker(new URL('./bpm.worker.ts',import.meta.url),{type:'module'});
    worker.onmessage=(event:MessageEvent<BeatAnalysis|null>)=>{
      if(this.analysisTokens[id]===token && this.info[id]) { this.info[id]!.analysis=event.data; this.emit(); }
      worker.terminate();
    };
    worker.onerror=()=>{worker.terminate(); if(this.analysisTokens[id]===token && this.info[id]) { this.info[id]!.analysis=null; this.emit(); }};
    worker.postMessage(small,[small.samples.buffer]);
    return true;
  }
  remove(id: DeckId): void {
    // Invalidate outstanding BPM analysis so a removed track cannot reappear.
    this.analysisTokens[id]++;this.loadRequests[id]++;
    this.decks[id].dispose();
    this.loops[id]=null;this.cues[id]=[null,null,null,null];
    delete this.info[id];
    this.emit();
  }
  dispose(): void { this.decks.A.dispose(); this.decks.B.dispose(); void this.context.close(); this.listeners.clear(); }
}
/** Waveform peaks: bounded cost for UI, no raw audio data sent elsewhere. */
export function calculatePeaks(buffer: AudioBuffer, bins = 360): number[] {
  const samples = buffer.getChannelData(0); const output: number[] = [];
  const step = Math.max(1, Math.floor(samples.length / bins));
  for (let i = 0; i < bins; i++) {
    const start = i * step; const end = Math.min(samples.length, start + step);
    let max = 0;
    for (let j = start; j < end; j += Math.max(1, Math.floor(step / 48))) max = Math.max(max, Math.abs(samples[j]));
    output.push(max);
  }
  // Draw quiet songs at full height too; near-silence stays flat.
  const loudest = Math.max(...output);
  return loudest > 0.005 ? output.map(v => v / loudest) : output;
}
