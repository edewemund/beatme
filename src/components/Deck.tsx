import { useRef, useState } from 'react';
import type { AudioEngine, DeckId } from '../engine/AudioEngine';
import { formatTime } from '../engine/math';
import { Waveform } from './Waveform';
const beatLabel = (beats: number) => `${beats===.125?'1/8':beats===.25?'1/4':beats===.5?'1/2':beats} beat${beats>1?'s':''}`;
export function Deck({ engine, id, tick, notify, selected }: { engine: AudioEngine; id: DeckId; tick: number; notify: (message: string) => void; selected: boolean }) {
  void tick;
  const input = useRef<HTMLInputElement>(null);
  const [dropping,setDropping] = useState(false);
  const transport = engine.decks[id]; const info = engine.getInfo(id);
  const progress = transport.duration ? transport.position / transport.duration : 0;
  const color = id === 'A' ? '#39c6f4' : '#d99bff';
  async function pick(file?: File) { if (!file) return; notify(`Loading ${file.name}...`); try { if(await engine.load(id,file)) notify(`Deck ${id}: ${file.name} loaded`); } catch(e) { notify(e instanceof Error ? e.message : 'Could not load track'); } }
  async function toggle() { try { if(transport.state==='playing') transport.pause(); else await engine.play(id); notify(''); } catch(e) { notify(e instanceof Error ? e.message : 'Playback failed'); } }
  const bpm=engine.getBpm(id), effective=engine.getEffectiveBpm(id);
  const tempo=Math.round((transport.playbackRate-1)*1000)/10;
  return <section className={`deck ${selected ? 'deck-selected' : ''} ${dropping ? 'deck-drop' : ''}`}
    onDragOver={e=>{e.preventDefault();setDropping(true);}} onDragLeave={()=>setDropping(false)} onDrop={e=>{e.preventDefault();setDropping(false);void pick(e.dataTransfer.files[0]);}} aria-label={`Deck ${id}`} style={{'--accent':color} as React.CSSProperties}>
    <div className="deck-header"><div><span className="eyebrow">DECK {id}</span><h2 title={info?.name}>{info?.name ?? 'Load or drop a track'}</h2></div><div className="deck-state"><span className="state">{selected ? 'KEYBOARD ACTIVE' : 'DECK ' + id}</span><span className="state">{transport.state.toUpperCase()}</span></div></div>
    <Waveform peaks={info?.peaks ?? Array(360).fill(0)} progress={progress} color={color} onSeek={ratio=>transport.seek(ratio*transport.duration)} />
    <div className="timing"><span>{formatTime(transport.position)}</span><span>{formatTime(transport.duration)}</span></div>
    {info?.warning && <p className="warning">{info.warning}</p>}
    <div className="transport">
      <button className="primary" onClick={()=>void toggle()} disabled={!info}>{transport.state==='playing'?'Pause':'Play'} <kbd className="keyhint">SPACE</kbd></button>
      <button onClick={()=>transport.seek(0)} disabled={!info}>Cue / Start <kbd className="keyhint">C</kbd></button>
      <button onClick={()=>input.current?.click()}>Load track</button>
      <button className="remove-track" disabled={!info} onClick={()=>{if(window.confirm(`Remove ${info?.name ?? 'this track'} from Deck ${id}? The original file on your computer will not be deleted.`)){engine.remove(id);notify(`Deck ${id}: track removed (original file untouched).`);}}}>Remove track</button>
      <input ref={input} hidden type="file" accept="audio/*,.mp3,.wav,.ogg,.m4a,.aac,.flac" onChange={e=>{ void pick(e.target.files?.[0]); e.currentTarget.value=''; }}/>
    </div>
    <div className="bpm-panel">
      <div className="bpm-heading"><strong>{bpm ? bpm.toFixed(1) : '—'} BPM</strong><span>{info?.analysis ? engine.hasClearBeat(id) ? (info.manualBpm ? 'Typed in by you' : `Confidence ${Math.round(info.analysis.confidence*100)}%`) : 'Only a guess. Type the BPM below to use SYNC.' : info?.analysis===null ? 'No clear beat found. Enter the BPM below.' : info ? 'Finding the beat...' : 'Load a track'}</span></div>
      <div className="bpm-heading"><span>Effective BPM: {effective?.toFixed(1) ?? '—'}</span><span>Tempo {tempo>0?'+':''}{tempo.toFixed(1)}%</span></div>
      <input aria-label={`Deck ${id} tempo`} type="range" min="-20" max="20" step="0.1" value={tempo} onChange={e=>engine.setTempo(id,Number(e.target.value))} disabled={!info}/>
      <div className="bpm-actions"><button onClick={()=>engine.setTempo(id,0)} disabled={!info}>Reset tempo</button><button onClick={()=>notify(engine.syncTo(id,id==='A'?'B':'A'))} disabled={!info}>SYNC → {id==='A'?'B':'A'}</button></div>
      <label className="manual-bpm">Correct BPM <input key={info?.id} aria-label={`Deck ${id} manual BPM`} type="number" min="40" max="240" step="0.1" placeholder="Enter BPM" disabled={!info} onChange={e=>{if(e.target.value) engine.setManualBpm(id,Number(e.target.value)); else engine.clearManualBpm(id);}}/></label>
      <small>SYNC matches the tempo and lines up the beats. Pitch changes with tempo.</small>
    </div>
    <section className="effects-panel" aria-label={`Deck ${id} effects`}>
      <div className="effects-title"><strong>3-BAND EQ + FILTER</strong><button disabled={!info} onClick={()=>{for(const band of ['low','mid','high'] as const)engine.setEq(id,band,0);engine.setFilter(id,0);}}>Reset effects</button></div>
      <div className="eq-grid">{(['low','mid','high'] as const).map(band=><label key={band}>{band.toUpperCase()} <span>{engine.getEq(id,band)>0?'+':''}{engine.getEq(id,band)} dB</span><input disabled={!info} aria-label={`Deck ${id} ${band} EQ`} type="range" min="-12" max="12" step="1" value={engine.getEq(id,band)} onChange={e=>engine.setEq(id,band,Number(e.target.value))}/></label>)}</div>
      <label className="effect-filter">FILTER <span>{engine.getFilter(id)===0?'OFF':engine.getFilter(id)<0?'LOW-PASS':'HIGH-PASS'}</span><input disabled={!info} aria-label={`Deck ${id} filter`} type="range" min="-1" max="1" step="0.05" value={engine.getFilter(id)} onChange={e=>engine.setFilter(id,Number(e.target.value))}/></label>
    </section>
    <section className="effects-panel" aria-label={`Deck ${id} loops and hot cues`}>
      <div className="effects-title"><strong>BEAT LOOPS</strong><span>{engine.getLoop(id)?`${formatTime(engine.getLoop(id)!.start)}–${formatTime(engine.getLoop(id)!.end)}`:'Off'}</span></div>
      <div className="effect-buttons">{([.125,.25,.5,1,2,4,8,16] as const).map((n)=>{
        const active=engine.getLoop(id)?.beats===n;
        const shortcut=n===.125?'Shift+1':n===.25?'Shift+2':n===.5?'Shift+3':n===1?'1':n===2?'2':n===4?'3':n===8?'4':'';
        return <button key={n} disabled={!info} className={active?'loop-active':''} aria-pressed={active} onClick={()=>notify(engine.toggleBeatLoop(id,n))}>{beatLabel(n)} {shortcut&&<kbd className="keyhint">{shortcut}</kbd>}</button>;
      })}<button disabled={!engine.getLoop(id)} onClick={()=>engine.clearLoop(id)}>Loop off</button></div>
      <label className="effect-filter">LOOP SPEED <strong>{engine.getLoopSpeed(id).toFixed(2)}×</strong> <kbd className="keyhint">[ / ]</kbd>
        <input aria-label={`Deck ${id} loop speed`} type="range" min="0.5" max="2" step="0.05" value={engine.getLoopSpeed(id)} disabled={!info} onChange={e=>engine.setLoopSpeed(id,Number(e.target.value))}/>
      </label>
      <div className="effect-buttons"><button disabled={!info} onClick={()=>engine.setLoopSpeed(id,1)}>Reset speed <kbd className="keyhint">\</kbd></button>
        <button disabled={!info} aria-pressed={engine.getLoopMode(id)==='vinyl'} className={engine.getLoopMode(id)==='vinyl'?'loop-active':''} onClick={()=>engine.setLoopMode(id,'vinyl')}>Vinyl</button>
        <button disabled={!info} aria-pressed={engine.getLoopMode(id)==='preserve'} className={engine.getLoopMode(id)==='preserve'?'loop-active':''} onClick={()=>engine.setLoopMode(id,'preserve')}>Keep pitch (experimental)</button></div>
      <small>Vinyl changes the pitch with the speed. Keep pitch can sound rough on very short loops. Loop speed only affects the loop.</small>
      <div className="effects-title"><strong>HOT CUES</strong><small>Click to jump · Shift+click to set · Alt+click to clear</small></div>
      <div className="effect-buttons">{[0,1,2,3].map(i=><button key={i} disabled={!info} className={engine.getCue(id,i)!==null?'cue-set':''} title="Click jump; Shift+click set; Alt+click clear" onClick={e=>{if(e.altKey)engine.clearHotCue(id,i);else if(e.shiftKey||engine.getCue(id,i)===null)engine.setHotCue(id,i);else engine.jumpHotCue(id,i);}}>{i+1}{engine.getCue(id,i)!==null?' ●':''}</button>)}</div>
    </section>
    <label className="fader-label">Channel volume <kbd className="keyhint">↑ ↓</kbd> <strong>{Math.round(engine.getVolume(id)*100)}%</strong>
      <input aria-label={`Deck ${id} volume`} type="range" min="0" max="1" step="0.01" value={engine.getVolume(id)} onChange={e=>engine.setVolume(id,Number(e.target.value))}/>
    </label>
  </section>;
}
