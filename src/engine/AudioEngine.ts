import { DeckTransport } from './DeckTransport.ts';
import { clamp, crossfaderGains } from './math.ts';
import type { BeatAnalysis } from './bpm';

export type DeckId = 'A' | 'B';
export interface DeckInfo { id: number; name: string; duration: number; warning?: string; peaks: number[]; analysis?: BeatAnalysis | null; manualBpm?: number; }
export class AudioEngine {
  readonly context: AudioContext;
  readonly decks: Record<DeckId, DeckTransport>;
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
  private x = 0.5;
  private readonly analysisTokens: Record<DeckId,number> = {A:0,B:0};
  private readonly loadRequests: Record<DeckId,number> = {A:0,B:0};
  private readonly volume: Record<DeckId, number> = { A: 0.85, B: 0.85 };
  constructor() {
    this.context = new AudioContext({ latencyHint: 'interactive' });
    this.channel = { A: this.context.createGain(), B: this.context.createGain() };
    this.fade = { A: this.context.createGain(), B: this.context.createGain() };
    this.master = this.context.createGain();
    const makeEq = () => ({low:this.context.createBiquadFilter(),mid:this.context.createBiquadFilter(),high:this.context.createBiquadFilter()});
    this.eq = {A:makeEq(),B:makeEq()};
    this.lowpass = {A:this.context.createBiquadFilter(),B:this.context.createBiquadFilter()};
    this.highpass = {A:this.context.createBiquadFilter(),B:this.context.createBiquadFilter()};
    // Headroom for two decks. There is no limiter, so large EQ boosts can still clip.
    this.master.gain.value = 0.7;
    for (const id of ['A','B'] as DeckId[]) {
      const e=this.eq[id];
      e.low.type='lowshelf';e.low.frequency.value=250;
      e.mid.type='peaking';e.mid.frequency.value=1100;e.mid.Q.value=0.8;
      e.high.type='highshelf';e.high.frequency.value=4000;
      this.lowpass[id].type='lowpass';this.lowpass[id].frequency.value=20000;this.lowpass[id].Q.value=0.7;
      this.highpass[id].type='highpass';this.highpass[id].frequency.value=10;this.highpass[id].Q.value=0.7;
      this.channel[id].connect(e.low);e.low.connect(e.mid);e.mid.connect(e.high);
      e.high.connect(this.lowpass[id]);this.lowpass[id].connect(this.highpass[id]);this.highpass[id].connect(this.fade[id]);this.fade[id].connect(this.master);
      this.channel[id].gain.value = this.volume[id];
    }
    this.master.connect(this.context.destination);
    this.decks = { A: new DeckTransport(this.context, this.channel.A), B: new DeckTransport(this.context, this.channel.B) };
    this.setCrossfader(0.5);
    for (const id of ['A','B'] as DeckId[]) this.decks[id].onEnded(() => this.emit());
  }
  subscribe(fn: () => void): () => void { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; }
  private emit(): void { for (const fn of this.listeners) fn(); }
  get crossfader(): number { return this.x; }
  getInfo(id: DeckId): DeckInfo | undefined { return this.info[id]; }
  getVolume(id: DeckId): number { return this.volume[id]; }
  async unlock(): Promise<void> { await this.context.resume(); this.emit(); }
  setCrossfader(position: number): void {
    this.x = clamp(position);
    const [a,b] = crossfaderGains(this.x);
    const now = this.context.currentTime;
    for (const [id, gain] of [['A',a],['B',b]] as const) {
      this.fade[id].gain.setTargetAtTime(gain, now, 0.012);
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
    const duration=beats*60/bpm;
    const start=deck.position;const end=Math.min(deck.duration,start+duration);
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
    this.decks[id].setRate(1+clamp(percent,-20,20)/100); this.emit();
  }
  syncTo(target: DeckId, reference: DeckId): string {
    const sourceBpm=this.getBpm(target), refBpm=this.getBpm(reference), refEffective=this.getEffectiveBpm(reference);
    const targetInfo=this.info[target], refInfo=this.info[reference];
    if(!sourceBpm || !refBpm || !refEffective || !targetInfo || !refInfo) return 'Wait for BPM analysis, or enter the BPM on both decks first.';
    // An 87 BPM track fits a 174 BPM one: count every second beat when that is the closer match.
    const factor=[1,2,.5].reduce((best,f)=>Math.abs(Math.log(refEffective*f/sourceBpm))<Math.abs(Math.log(refEffective*best/sourceBpm))-1e-9?f:best,1);
    const rate=refEffective*factor/sourceBpm;
    if(rate < 0.8 || rate > 1.2) return 'These tracks are more than 20% apart in tempo. Correct the BPM or choose closer tracks.';
    this.decks[target].setRate(rate);
    // Positions are in track time, so each deck's beat length comes from its own unadjusted BPM.
    const refInterval=60/(refBpm*factor), targetInterval=60/sourceBpm;
    const refBeats=(this.decks[reference].position-(refInfo.analysis?.firstBeat ?? 0))/refInterval;
    const phase=(refBeats-Math.floor(refBeats))*targetInterval;
    const targetFirst=(targetInfo.analysis?.firstBeat ?? 0)+phase;
    let beat=Math.round((this.decks[target].position-targetFirst)/targetInterval);
    if(targetFirst+beat*targetInterval<0) beat++;
    this.decks[target].seek(targetFirst+beat*targetInterval);
    this.emit();
    return `Deck ${target} matched to Deck ${reference} at ${(refEffective*factor).toFixed(1)} BPM. Beat alignment is approximate.`;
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
    this.decks[id].setRate(1);
    this.clearLoop(id);this.cues[id]=[null,null,null,null];
    this.decks[id].load(buffer);
    this.info[id] = { id: token, name: file.name, duration: buffer.duration,
      warning: buffer.duration > 480 ? 'Long track: higher memory usage.' : undefined,
      peaks: calculatePeaks(buffer) };
    this.emit();
    // Transfer a downsampled copy to a worker, avoiding CPU-heavy BPM work on the UI thread.
    const stride=Math.max(1,Math.floor(buffer.sampleRate/11025));
    const raw=buffer.getChannelData(0);
    const sampled=new Float32Array(Math.ceil(raw.length/stride));
    for(let i=0;i<sampled.length;i++) sampled[i]=raw[i*stride] ?? 0;
    const worker=new Worker(new URL('./bpm.worker.ts',import.meta.url),{type:'module'});
    worker.onmessage=(event:MessageEvent<BeatAnalysis|null>)=>{
      if(this.analysisTokens[id]===token && this.info[id]) { this.info[id]!.analysis=event.data; this.emit(); }
      worker.terminate();
    };
    worker.onerror=()=>{worker.terminate(); if(this.analysisTokens[id]===token && this.info[id]) { this.info[id]!.analysis=null; this.emit(); }};
    worker.postMessage({samples:sampled,sampleRate:buffer.sampleRate/stride},[sampled.buffer]);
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
