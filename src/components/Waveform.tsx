import { useRef } from 'react';
import { clamp } from '../engine/math';
export function Waveform({ peaks, progress, color, onSeek }: { peaks: number[]; progress: number; color: string; onSeek: (ratio: number) => void }) {
  const ref = useRef<SVGSVGElement>(null);
  const w = 720; const h = 108;
  const bars = peaks.map((v,i) => {
    const bh = Math.max(2, Math.min(96, v * 96));
    return <rect key={i} x={i*2} y={(h-bh)/2} width="1.35" height={bh} fill={i/peaks.length <= progress ? color : '#58617b'} />;
  });
  return <svg ref={ref} className="waveform" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" role="slider" aria-label="Seek track" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress*100)} tabIndex={0}
    onClick={e => { const r=e.currentTarget.getBoundingClientRect(); onSeek(clamp((e.clientX-r.left)/r.width)); }}
    onKeyDown={e=>{ if(e.key==='ArrowLeft'||e.key==='ArrowRight'){ e.preventDefault(); onSeek(clamp(progress+(e.key==='ArrowRight'?0.02:-0.02))); } }}>
    <rect width={w} height={h} fill="#101a30" rx="10" />{bars}
    <line x1={progress*w} y1="0" x2={progress*w} y2={h} stroke="#f8fafc" strokeWidth="2" />
  </svg>;
}
