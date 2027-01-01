import { useEffect, useRef, useState } from 'react';
import type { AudioEngine, DeckId, DeckInfo } from '../engine/AudioEngine';
import { CLEAR_BEAT } from '../engine/bpm';
import { shrink } from '../engine/samples';
import { formatTime } from '../engine/math';
import type { MusicFeatures } from '../engine/musicAnalysis';
import { fileFingerprint, readAnalysis, writeAnalysis } from '../engine/analysisCache';

type Track = { id: number; file: File; bpm: number | null; confidence: number; firstBeat: number; cue: number; confidenceLabel: string; status: 'analysing'|'ready'|'unknown'; features?: MusicFeatures; cached?: boolean; error?: string };
type Phase = 'idle'|'loading'|'playing'|'transition';
const other = (id: DeckId): DeckId => id === 'A' ? 'B' : 'A';
const oppositePosition = (id: DeckId) => id === 'A' ? 0 : 1;
/** Auto-DJ changes a song's speed by at most this much, so nothing sounds sped up. */
const MAX_STRETCH = 1.08;
const trackKey = (f: File) => `${f.name}|${f.size}|${f.lastModified}`;

export function AutoDJ({ engine, notify }: { engine: AudioEngine; notify: (text: string) => void }) {
  const [tracks, setTracks] = useState<Track[]>([]);
  const tracksRef = useRef<Track[]>([]);
  const [enabled, setEnabled] = useState(false);
  const enabledRef = useRef(false);
  const [phase, setPhase] = useState<Phase>('idle');
  const phaseRef = useRef<Phase>('idle');
  const [duration, setDuration] = useState(10);
  const durationRef = useRef(10);
  const [played, setPlayed] = useState<number[]>([]);
  const playedRef = useRef<number[]>([]);
  const currentRef = useRef<DeckId>('A');
  const incomingRef = useRef<DeckId>('B');
  const transitionRef = useRef<{start: number; from: number; to: number; seconds: number} | null>(null);
  const loadingRef = useRef(false);
  const skipRef = useRef(false);
  const epochRef = useRef(0);
  const [detail, setDetail] = useState('Add at least two tracks to create an Auto-DJ queue.');
  const idRef = useRef(0);
  const activeTrackRef = useRef<Track | null>(null);
  const pendingTrackRef = useRef<Track | null>(null);
  /** The next song, decoded early on the silent deck so the mix can start without a gap. */
  const preparedRef = useRef<DeckInfo | null>(null);
  const workerRefs = useRef<Set<Worker>>(new Set());
  function setQueue(next: Track[]) { tracksRef.current = next; setTracks(next); }
  function markPlayed(id: number) { if (!playedRef.current.includes(id)) { playedRef.current = [...playedRef.current,id]; setPlayed([...playedRef.current]); } }
  /** Songs often finish with seconds of silence; mix out before that. */
  function songEnd(deck: DeckId) { const length=engine.decks[deck].duration; return Math.min(length,activeTrackRef.current?.features?.end??length); }
  function setMode(p: Phase) { phaseRef.current=p; setPhase(p); }
  function stop(message='Auto-DJ stopped. Manual controls are available.') {
    enabledRef.current=false; setEnabled(false); epochRef.current++;
    transitionRef.current=null; loadingRef.current=false; skipRef.current=false; preparedRef.current=null; setMode('idle');
    setDetail(message); notify(message);
  }
  // Decode locally, analyse in a worker, and cache signal-derived features in IndexedDB.
  async function analyse(track: Track) {
    try {
      let cacheKey: string | null = null;
      try { cacheKey = await fileFingerprint(track.file); } catch { /* Private mode or WebCrypto unavailable */ }
      let features: MusicFeatures | null = null;
      let cached = false;
      if (cacheKey) {
        try { features = await readAnalysis(cacheKey); cached = features !== null; } catch { /* IndexedDB unavailable */ }
      }
      if (!features) {
        const data = await track.file.arrayBuffer();
        const buffer = await engine.context.decodeAudioData(data);
        const small = shrink(buffer);
        features = await new Promise<MusicFeatures>((resolve,reject)=>{
          const worker = new Worker(new URL('../engine/musicAnalysis.worker.ts',import.meta.url),{type:'module'});
          workerRefs.current.add(worker);
          worker.onmessage=(e:MessageEvent<{ok:boolean;features?:MusicFeatures;error?:string}>)=>{
            workerRefs.current.delete(worker);worker.terminate();
            if(e.data.ok && e.data.features)resolve(e.data.features);
            else reject(new Error(e.data.error??'Analysis failed'));
          };
          worker.onerror=()=>{workerRefs.current.delete(worker);worker.terminate();reject(new Error('Worker failed'));};
          worker.postMessage(small,[small.samples.buffer]);
        });
        if(cacheKey)try {await writeAnalysis(cacheKey,features);}catch{/* Cache is best effort */}
      }
      if(tracksRef.current.some(t=>t.id===track.id)) setQueue(tracksRef.current.map(t=>t.id===track.id?{
        ...t,bpm:features.bpm,confidence:features.confidence,firstBeat:features.firstBeat,
        cue:features.cue,confidenceLabel:features.confidence>0.25?'medium':'low',
        features,cached,status:features.bpm?'ready':'unknown'
      }:t));
    } catch(e) {
      if(tracksRef.current.some(t=>t.id===track.id)) setQueue(tracksRef.current.map(t=>t.id===track.id?{...t,status:'unknown',error:e instanceof Error?e.message:'Analysis failed'}:t));
    }
  }
  function addFiles(files: FileList | null) {
    if(!files || enabledRef.current) return;
    const existing=new Set(tracksRef.current.map(t=>trackKey(t.file)));
    const added: Track[]=[];
    for(const file of Array.from(files)) {
      if(!(/\.(mp3|wav|ogg|m4a|aac|flac)$/i.test(file.name)||file.type.startsWith('audio/'))) continue;
      if(file.size>350*1024*1024 || existing.has(trackKey(file))) continue;
      existing.add(trackKey(file));added.push({id:++idRef.current,file,bpm:null,confidence:0,firstBeat:0,cue:0,confidenceLabel:'unknown',status:'analysing'});
    }
    setQueue([...tracksRef.current,...added]);
    for(const track of added) void analyse(track);
  }
  function chooseNext(referenceBpm: number | null): Track | undefined {
    const remaining=tracksRef.current.filter(t=>!playedRef.current.includes(t.id));
    if(!remaining.length)return undefined;
    if(!referenceBpm)return remaining[0];
    // Prefer reliable BPM matches within a moderate tempo adjustment; otherwise preserve queue order.
    const scored=remaining.map((t,i)=>{
      if(!t.bpm || t.confidence<CLEAR_BEAT)return {t,i,score:1000+i};
      const ratios=[t.bpm,t.bpm*2,t.bpm/2].map(b=>Math.abs(Math.log(b/referenceBpm)));
      const delta=Math.min(...ratios);
      return {t,i,score:delta<=Math.log(MAX_STRETCH)?delta*100+i*0.02:200+delta*100+i*0.02};
    });
    scored.sort((a,b)=>a.score-b.score);
    return scored[0].t;
  }
  async function loadNext(deck: DeckId, referenceBpm: number|null, token: number, quiet=false): Promise<boolean> {
    if(loadingRef.current)return false;
    const next=chooseNext(referenceBpm);
    if(!next)return false;
    loadingRef.current=true;
    if(!quiet){setMode('loading');setDetail(`Loading ${next.file.name} into Deck ${deck}...`);}
    try {
      if(!await engine.load(deck,next.file))throw new Error('another track was loaded on that deck');
      if(token!==epochRef.current || !enabledRef.current)return false;
      if(next.bpm) engine.setAnalysis(deck,{bpm:next.bpm,confidence:next.confidence,firstBeat:next.firstBeat,interval:60/next.bpm,beats:next.features?.beats,steady:next.features?.steady});
      engine.clearLoop(deck);
      engine.setTempo(deck,0);
      pendingTrackRef.current=next;preparedRef.current=engine.getInfo(deck)??null;
      setDetail(quiet?`Up next: ${next.file.name}`:`Ready: ${next.file.name} on Deck ${deck}`);
      return true;
    } catch(e) {
      if(token===epochRef.current) {
        markPlayed(next.id);
        setDetail(`Skipped ${next.file.name}: ${e instanceof Error?e.message:'Cannot decode audio'}`);
      }
      return false;
    } finally { loadingRef.current=false; }
  }
  async function start() {
    if(enabledRef.current)return;
    if(tracksRef.current.length<2){setDetail('Add at least two tracks before starting Auto-DJ.');return;}
    try { await engine.unlock(); } catch {setDetail('Click Enable audio first.');return;}
    const token=++epochRef.current;
    playedRef.current=[];setPlayed([]);currentRef.current='A';incomingRef.current='B';activeTrackRef.current=null;pendingTrackRef.current=null;preparedRef.current=null;
    enabledRef.current=true;setEnabled(true);setMode('loading');
    engine.decks.A.pause();engine.decks.B.pause();engine.setCrossfader(0);
    let ok=false;
    // Skip files that cannot be read instead of giving up on the whole queue.
    while(!ok && token===epochRef.current && chooseNext(null)) ok=await loadNext('A',null,token);
    if(!ok || token!==epochRef.current){if(token===epochRef.current)stop('None of these songs could be loaded.');return;}
    activeTrackRef.current=pendingTrackRef.current;markPlayed(pendingTrackRef.current!.id);preparedRef.current=null;
    try { await engine.decks.A.play(); } catch {stop('The browser blocked playback. Click Enable audio and try again.');return;}
    if(token!==epochRef.current)return;
    setMode('playing');setDetail('Auto-DJ is playing. It will pick the song with the closest tempo next.');
  }
  async function beginTransition(force=false) {
    if(!enabledRef.current || loadingRef.current || transitionRef.current)return;
    const from=currentRef.current, to=other(from), token=epochRef.current;
    const reference=engine.getEffectiveBpm(from);
    if(!tracksRef.current.some(t=>!playedRef.current.includes(t.id))) {
      if(force)setDetail('No more songs in the queue.');return;
    }
    const ready=preparedRef.current!==null && preparedRef.current===engine.getInfo(to);
    const ok=ready || await loadNext(to,reference,token);
    if(token!==epochRef.current || !enabledRef.current)return;
    if(!ok){setMode('playing');if(!tracksRef.current.some(t=>!playedRef.current.includes(t.id)))setDetail('No playable tracks remain.');return;}
    // Start at a detected, quieter beat-aligned entry point, not necessarily at 0.
    const incomingTrack=pendingTrackRef.current;
    const entry=incomingTrack?.cue ?? 0;
    engine.decks[to].seek(Math.max(0,Math.min(entry,engine.decks[to].duration-2)));
    preparedRef.current=null;if(incomingTrack)markPlayed(incomingTrack.id);
    engine.setCrossfader(oppositePosition(from));
    try { await engine.decks[to].play(); } catch {stop('Incoming track could not start.');return;}
    if(token!==epochRef.current)return;
    // Match the beat while both songs run and the new one is still silent.
    const bpm=engine.getBpm(to);
    if(bpm && reference && engine.hasClearBeat(to) && engine.hasClearBeat(from)) {
      const stretch=Math.min(...[1,2,.5].map(f=>Math.abs(Math.log(reference*f/bpm))));
      if(stretch<=Math.log(MAX_STRETCH)) engine.syncTo(to,from);
    }
    const seconds=Math.min(durationRef.current,Math.max(2,(songEnd(from)-engine.decks[from].position)/engine.decks[from].playbackRate));
    transitionRef.current={start:performance.now(),from:oppositePosition(from),to:oppositePosition(to),seconds};
    setMode('transition');setDetail(`Mixing Deck ${from} → Deck ${to} at ${engine.getEffectiveBpm(to)?.toFixed(1)??'?'} BPM over ${seconds.toFixed(0)} seconds.`);
  }
  useEffect(()=>{
    const timer=window.setInterval(()=>{
      if(!enabledRef.current || loadingRef.current)return;
      const tr=transitionRef.current;
      if(tr) {
        const fraction=Math.min(1,(performance.now()-tr.start)/(tr.seconds*1000));
        engine.setCrossfader(tr.from+(tr.to-tr.from)*fraction,fraction<1?.06:.012);
        if(fraction>=1) {
          const previous=currentRef.current;
          engine.decks[previous].pause();currentRef.current=other(previous);activeTrackRef.current=pendingTrackRef.current;
          transitionRef.current=null;skipRef.current=false;setMode('playing');
          setDetail(`Deck ${currentRef.current} is now playing.`);
        }
        return;
      }
      if(phaseRef.current!=='playing')return;
      const deck=engine.decks[currentRef.current];
      // The song was sped up or slowed down to match the last one; ease it back to normal.
      if(deck.playbackRate!==1) {
        const gap=1-deck.playbackRate, move=Math.sign(gap)*Math.min(Math.abs(gap),.0005);
        engine.setTempo(currentRef.current,Math.abs(gap)<.0005?0:(deck.playbackRate+move-1)*100);
      }
      const end=songEnd(currentRef.current);
      const remaining=(end-deck.position)/deck.playbackRate;
      const hasNext=tracksRef.current.some(t=>!playedRef.current.includes(t.id));
      // Prefer a 16-beat phrase boundary in the final part of the outgoing song.
      // On low-confidence tracks, fall back to a near-end crossfade.
      const bpm=engine.getEffectiveBpm(currentRef.current);
      const currentTrack=activeTrackRef.current;
      const reliable=!!(bpm && currentTrack && currentTrack.confidence>=CLEAR_BEAT);
      const interval=bpm ? 60/bpm : 0;
      const phrase=interval*16;
      const target=Math.max(0,end-durationRef.current-2);
      let planned=target;
      if(reliable && phrase>0) {
        const anchor=currentTrack!.firstBeat;
        planned=anchor+Math.floor((target-anchor)/phrase)*phrase;
        if(planned<Math.max(0,end-50))planned=target;
      }
      const next=other(currentRef.current);
      const prepared=preparedRef.current!==null && preparedRef.current===engine.getInfo(next);
      const analysing=tracksRef.current.some(t=>t.status==='analysing' && !playedRef.current.includes(t.id));
      if(hasNext && !prepared && !skipRef.current && deck.position<planned && (!analysing || remaining<durationRef.current+20)) {
        void loadNext(next,engine.getEffectiveBpm(currentRef.current),epochRef.current,true);
        return;
      }
      if((skipRef.current || deck.position>=planned || remaining<=durationRef.current+1) && hasNext) {
        skipRef.current=false;void beginTransition();
      } else if(!hasNext && deck.state!=='playing' && deck.position>=deck.duration-.05) {
        stop('Auto-DJ finished the playlist.');
      }
    },100);
    return ()=>window.clearInterval(timer);
  },[engine]);
  useEffect(()=>()=>{epochRef.current++;for(const w of workerRefs.current)w.terminate();workerRefs.current.clear();},[]);
  const remaining=tracks.filter(t=>!played.includes(t.id)).length;
  return <section className="autodj-panel" aria-label="Auto-DJ playlist">
    <div className="mixer-heading"><div><span className="eyebrow">HANDS-FREE MIXING</span><h2>Auto-DJ</h2></div><span>{tracks.length} tracks · {remaining} queued</span></div>
    <p>Add a few songs and press start. Auto-DJ finds each song's tempo, picks the closest match, lines up the beats and crossfades near the end.</p>
    <div className="autodj-actions">
      <label className="autodj-upload">Add songs <input type="file" accept="audio/*,.mp3,.wav,.ogg,.m4a,.aac,.flac" multiple disabled={enabled} onChange={e=>{addFiles(e.target.files);e.currentTarget.value='';}}/></label>
      <button className="primary" disabled={enabled||tracks.length<2} onClick={()=>void start()}>Start Auto-DJ</button>
      <button disabled={!enabled} onClick={()=>{if(!tracksRef.current.some(t=>!playedRef.current.includes(t.id))){setDetail('No more songs in the queue.');return;}skipRef.current=true;setDetail('Mixing into the next song...');}}>Skip / Mix next</button>
      <button disabled={!enabled} onClick={()=>stop('Manual takeover: Auto-DJ stopped. Decks remain playable.')}>Stop / Manual takeover</button>
      <button disabled={enabled||tracks.length===0} onClick={()=>{setQueue([]);playedRef.current=[];setPlayed([]);}}>Clear queue</button>
    </div>
    <label className="autodj-duration">Transition duration <strong>{duration}s</strong> <input type="range" min="4" max="24" step="1" value={duration} onChange={e=>{const n=Number(e.target.value);setDuration(n);durationRef.current=n;}}/></label>
    <p className="autodj-status" role="status"><strong>{enabled?phase.toUpperCase():'READY'}</strong> · {detail}</p>
    <ol className="autodj-list">{tracks.map(t=><li key={t.id}><span>{played.includes(t.id)?'✓ ':''}{t.file.name}</span><small>{t.status==='analysing'?'Analysing locally…':t.features?`${t.bpm?.toFixed(1)??'?'} BPM · ${Math.round(t.confidence*100)}% sure · ${t.features.energyProfile} energy · mixes in from ${formatTime(t.cue)}`:t.error?`Analysis failed: ${t.error}`:'BPM unknown'}</small><button disabled={enabled} aria-label={`Remove ${t.file.name} from queue`} onClick={()=>setQueue(tracksRef.current.filter(item=>item.id!==t.id))}>Remove</button></li>)}</ol>
    <small>Changing the tempo also changes the pitch. To use the decks yourself, press Stop / Manual takeover first.</small>
  </section>;
}
