import { beatNear, CLEAR_BEAT, estimateBpm } from './bpm.ts';

export type MusicFeatures = {
  version: 2; bpm: number | null; confidence: number; firstBeat: number; beats: number[]; steady: boolean; cue: number;
  /** Where the music fades into silence, in seconds. */ end: number;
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
  // Skip silence at both ends: start on the first beat you can hear, and mix out before the song has faded away.
  const audible = (p90 || Math.max(0, ...energy)) * .12;
  const first = Math.max(0, energy.findIndex(v => v > audible));
  let last = energy.length; while (last > first + 1 && energy[last - 1] <= audible) last--;
  const end = Math.min(duration, last * stepSeconds);
  let cue = 0;
  if (beat && beat.confidence >= CLEAR_BEAT) { const near = beatNear(beat, first, beat.bpm); cue = Math.max(0, near.beat < first - .05 ? near.beat + near.interval : near.beat); }
  else if (first > 1) cue = first;
  return {version:2,bpm:beat?.bpm??null,confidence:beat?.confidence??0,firstBeat:beat?.firstBeat??0,beats:beat?.beats??[],steady:beat?.steady??true,cue,end,duration,energy,energySeconds:stepSeconds,phraseCandidates,onsetCandidates,energyProfile,moodHint,source:'browser'};
}
