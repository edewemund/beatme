import { useEffect, useRef, useState } from 'react';
import { AudioEngine } from './engine/AudioEngine';
import type { DeckId } from './engine/AudioEngine';
import { Deck } from './components/Deck';
import { AutoDJ } from './components/AutoDJ';
import './styles/app.css';
export default function App() {
  const engineRef = useRef<AudioEngine | null>(null);
  if (!engineRef.current) engineRef.current = new AudioEngine();
  const engine = engineRef.current;
  const [,setVersion] = useState(0);
  const [message,setMessage] = useState('Load two songs to start mixing.');
  const [ready,setReady] = useState(engine.context.state === 'running');
  const [activeDeck,setActiveDeck] = useState<DeckId>('A');
  const [showHelp,setShowHelp] = useState(false);
  useEffect(() => {
    const unsub = engine.subscribe(()=>setVersion(v=>v+1));
    let active = true;
    const timer = window.setInterval(()=>{ if(active) {engine.tickLoops();setVersion(v=>v+1);} }, 90);
    return ()=>{ active=false; window.clearInterval(timer); unsub(); engine.dispose(); };
  },[engine]);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey) return;
      const el = event.target;
      if (el instanceof HTMLElement && (el.isContentEditable || ['TEXTAREA','SELECT'].includes(el.tagName))) return;
      const key = event.key.toLowerCase();
      if (el instanceof HTMLInputElement) {
        // Sliders keep their own movement keys; every other shortcut still works after you touch one.
        if (el.type === 'range') { if (/^(arrow|page|home|end)/.test(key)) return; }
        else if (el.type !== 'file' || key === ' ' || key === 'enter') return;
      }
      // Holding a key repeats seeking and faders, but must not flicker play, loops or the active deck.
      if (event.repeat && !/^(arrow|[zx[\]])/.test(key)) { if (key === ' ') event.preventDefault(); return; }
      // Shift+Tab still moves the focus, so the page can be used without a mouse.
      if (event.shiftKey && key === 'tab') return;
      if (key === '?' || (event.shiftKey && key === '/')) {
        event.preventDefault(); setShowHelp(v=>!v); return;
      }
      if (key === 'escape') { setShowHelp(false); return; }
      if (event.key === 'CapsLock' || key === 'tab') {
        event.preventDefault(); setActiveDeck(d=>d==='A'?'B':'A'); return;
      }
      // Shift+P: exclusive playback on the selected deck; pause the other deck.
      if (event.shiftKey && key === 'p') {
        event.preventDefault();
        if (!engine.getInfo(activeDeck)) { setMessage(`Load a track into Deck ${activeDeck} first.`); return; }
        const otherDeck: DeckId = activeDeck === 'A' ? 'B' : 'A';
        engine.decks[otherDeck].pause();
        void engine.play(activeDeck).then(() =>
          setMessage(`Deck ${activeDeck} playing; Deck ${otherDeck} paused. Stop Auto-DJ before using manual shortcuts.`)
        ).catch(() => setMessage('Playback blocked. Click Enable audio.'));
        return;
      }
      const deck = engine.decks[activeDeck];
      if (key === ' ' || key === 'spacebar') {
        event.preventDefault();
        if (!engine.getInfo(activeDeck)) { setMessage(`Load a track into Deck ${activeDeck} first.`); return; }
        if (deck.state === 'playing') deck.pause();
        else void engine.play(activeDeck).catch(()=>setMessage('Playback blocked. Click Enable audio.'));
        return;
      }
      if (event.shiftKey && /^[1-3]$/.test(event.code.replace('Digit',''))) {
        event.preventDefault();
        const beats = ([.125,.25,.5] as const)[Number(event.code.slice(-1))-1];
        setMessage(engine.toggleBeatLoop(activeDeck,beats)); return;
      }
      if (key === '[' || key === ']') {
        event.preventDefault();engine.setLoopSpeed(activeDeck,engine.getLoopSpeed(activeDeck)+(key===']'?.05:-.05));return;
      }
      if (key === '\\' || event.code === 'Backslash') {
        event.preventDefault();engine.setLoopSpeed(activeDeck,1);return;
      }
      if (!event.shiftKey && /^[1-4]$/.test(key)) {
        event.preventDefault();
        const beats = ([1,2,4,8] as const)[Number(key)-1];
        setMessage(engine.toggleBeatLoop(activeDeck, beats));
        return;
      }
      if (key === 'c' && engine.getInfo(activeDeck)) { event.preventDefault(); deck.seek(0); return; }
      if ((key === 'arrowleft' || key === 'arrowright') && engine.getInfo(activeDeck)) {
        event.preventDefault(); deck.seek(deck.position + (key==='arrowleft'?-5:5)); return;
      }
      if (key === 'arrowup' || key === 'arrowdown') {
        event.preventDefault(); engine.setVolume(activeDeck, engine.getVolume(activeDeck)+(key==='arrowup'?0.05:-0.05)); return;
      }
      if (key === 'z' || key === 'x') {
        event.preventDefault(); engine.setCrossfader(engine.crossfader+(key==='z'?-0.05:0.05)); return;
      }
      if (key === 'v') { event.preventDefault(); engine.setCrossfader(0.5); return; }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [engine, activeDeck]);
  useEffect(() => {
    // A file dropped beside a deck would otherwise replace the page and stop the mix.
    const ignore = (event: DragEvent) => event.preventDefault();
    window.addEventListener('dragover', ignore); window.addEventListener('drop', ignore);
    return () => { window.removeEventListener('dragover', ignore); window.removeEventListener('drop', ignore); };
  }, []);
  async function start() { try { await engine.unlock(); setReady(engine.context.state === 'running'); } catch { setMessage('Audio start blocked. Click Enable Audio again.'); } }
  return <main className="shell">
    <header className="topbar"><div><span className="logo">BEAT<span>ME</span></span><span className="subtitle">DJ STUDIO IN YOUR BROWSER</span></div><span className="pill">BETA</span></header>
    <section className="hero"><div><span className="eyebrow">YOUR MUSIC. YOUR MIX.</span><h1>Mix two tracks. Feel the beat.</h1><p>Your songs play on this computer and are never uploaded.</p></div><button className={ready?'enabled':'primary enable'} onClick={()=>void start()}>{ready?'✓ Audio enabled':'Enable audio'}</button></section>
    <section className="keyboard-bar" aria-label="Keyboard controls"><span>Keyboard deck: <strong>{activeDeck}</strong></span><button onClick={()=>setActiveDeck(d=>d==='A'?'B':'A')}>Switch deck <kbd>CAPS LOCK / TAB</kbd></button><span>Play <kbd>SPACE</kbd></span><span>Solo deck <kbd>SHIFT + P</kbd></span><span>Loops <kbd>1–4 / SHIFT+1–3</kbd></span><span>Crossfader <kbd>Z / X</kbd></span><button onClick={()=>setShowHelp(v=>!v)}>Shortcuts <kbd>?</kbd></button></section>
    {showHelp && <section className="shortcut-help" aria-label="Keyboard shortcuts"><strong>Keyboard shortcuts</strong><p>Caps Lock / Tab: switch active deck · Shift+Tab: move between buttons · Space: play/pause · Shift+P: play selected deck and pause the other · C: cue/start · ← / →: seek 5 seconds · ↑ / ↓: volume ±5% · 1 / 2 / 3 / 4: toggle 1 / 2 / 4 / 8-beat loops · Shift+1/2/3: 1/8, 1/4, 1/2 beat · [ / ]: loop speed · \: reset loop speed · Z / X: crossfader ±5% · V: centre crossfader · ?: toggle this guide · Esc: close</p><small>Shortcuts pause while you type in a box. On a slider, the arrow keys move the slider. Caps Lock also changes typing case in Windows.</small></section>}
    <div className="deck-grid"><Deck engine={engine} id="A" tick={engine.decks.A.position} notify={setMessage} selected={activeDeck==='A'}/><Deck engine={engine} id="B" tick={engine.decks.B.position} notify={setMessage} selected={activeDeck==='B'}/></div>
    <section className="mixer"><div className="mixer-heading"><div><span className="eyebrow">MASTER MIXER</span><h2>Crossfader</h2></div><span>{Math.round(engine.crossfader*100)}% toward B</span></div>
      <div className="crossfader-labels"><span>DECK A <kbd className="keyhint">Z</kbd></span><span>CENTRE <kbd className="keyhint">V</kbd></span><span>DECK B <kbd className="keyhint">X</kbd></span></div>
      <input aria-label="Crossfader" type="range" min="0" max="1" step="0.001" value={engine.crossfader} onChange={e=>engine.setCrossfader(Number(e.target.value))}/>
      <div className="crossfader-buttons"><button onClick={()=>engine.setCrossfader(0)}>A only</button><button onClick={()=>engine.setCrossfader(0.5)}>Centre</button><button onClick={()=>engine.setCrossfader(1)}>B only</button></div>
    </section>
    <AutoDJ engine={engine} notify={setMessage}/>
    <p className="status" role="status" aria-live="polite">{message || 'Ready to mix.'}</p>
    <footer>BEATME · BPM and beat matching are estimates, so trust your ears. · Best in Chrome or Edge on a computer.</footer>
  </main>;
}
