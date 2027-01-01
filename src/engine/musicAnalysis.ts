import { estimateBpm } from './bpm.ts';

export type MusicFeatures = {
  version: 1; bpm: number | null; confidence: number; firstBeat: number; cue: number;
  duration: number; energy: number[]; energySeconds: number;
  phraseCandidates: number[]; onsetCandidates: number[];
  energyProfile: 'low'|'medium'|'high'|'unknown';
  moodHint: 'calm'|'steady'|'energetic'|'unknown';
  source: 'browser';
};

// These are signal-derived heuristics, NOT trained genre, vocal, or section classifiers.
export function analyseMusic(samples: Float32Array, sampleRate: number): MusicFeatures {
  const duration = samples.length / sampleRate;
  const beat = estimateBpm(samples, sampleRate);
  const stepSeconds = 1;
  const window = Math.max(1, Math.round(sampleRate * stepSeconds));
  const energy: number[] = [];
  for (let start = 0; start < samples.length; start += window) {
    let sum = 0; const end = Math.min(samples.length, start + window);
    for (let i = start; i < end; i += 4) sum += samples[i] * samples[i];
    energy.push(Math.sqrt(sum / Math.max(1, Math.ceil((end - start) / 4))));
  }
  const sorted = [...energy].sort((a,b)=>a-b);
  const median = sorted[Math.floor(sorted.length/2)] ?? 0;
  const p90 = sorted[Math.floor(sorted.length*0.9)] ?? 0;
  const energyProfile = p90 < 0.035 ? 'low' : p90 > 0.16 ? 'high' : 'medium';
  const moodHint = !energy.length ? 'unknown' : energyProfile === 'low' ? 'calm' : energyProfile === 'high' ? 'energetic' : 'steady';
  const onsetCandidates: number[] = [];
  for (let i=2;i<energy.length-1;i++) {
    if (energy[i] > energy[i-1]*1.65 && energy[i] > median*1.15 && energy[i] >= energy[i+1]*0.75) onsetCandidates.push(i);
  }
  const phraseCandidates: number[] = [];
  if (beat?.bpm && beat.bpm > 0) {
    const phraseSeconds = 16 * 60 / beat.bpm;
    for (let t=Math.max(0,beat.firstBeat);t<duration;t+=phraseSeconds) phraseCandidates.push(Number(t.toFixed(2)));
  }
  let cue = 0, best = Infinity;
  for (const t of phraseCandidates) {
    if (t > Math.min(duration*.35,90) || t + 8*60/(beat?.bpm ?? 120)>duration) break;
    const index = Math.floor(t/stepSeconds);
    const avg = energy.slice(index,index+4).reduce((a,b)=>a+b,0)/Math.max(1,energy.slice(index,index+4).length);
    const score = avg + 0.002*t/Math.max(1,duration);
    if (score<best) {best=score;cue=t;}
  }
  return {version:1,bpm:beat?.bpm??null,confidence:beat?.confidence??0,firstBeat:beat?.firstBeat??0,cue,duration,energy,energySeconds:stepSeconds,phraseCandidates,onsetCandidates,energyProfile,moodHint,source:'browser'};
}
