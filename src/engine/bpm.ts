/** Offline, approximate tempo and beat phase detector. Does not claim perfect beat grids. */
export interface BeatAnalysis { bpm: number; confidence: number; firstBeat: number; interval: number }
export function estimateBpm(samples: Float32Array, sampleRate: number): BeatAnalysis | null {
  if (sampleRate <= 0 || samples.length < sampleRate * 8) return null;
  const hop = Math.max(1, Math.round(sampleRate / 100));
  const envelope: number[] = [];
  for (let i = 0; i + hop <= samples.length; i += hop) {
    let energy = 0;
    for (let j = i; j < i + hop; j += 4) energy += Math.abs(samples[j]);
    envelope.push(energy / Math.ceil(hop / 4));
  }
  // Positive energy change approximates percussive onsets.
  const onset = envelope.map((v,i)=>Math.max(0,v - (envelope[i-1] ?? v)));
  const mean = onset.reduce((a,b)=>a+b,0) / onset.length;
  if (mean < 0.00003) return null;
  const centered = onset.map(v=>Math.max(0,v - mean * 0.6));
  const fps = sampleRate / hop;
  let best = {score:-1,bpm:0,lag:0};
  const scores: {score:number;bpm:number;lag:number}[] = [];
  for (let bpm=70; bpm<=180; bpm+=0.5) {
    const lag = Math.round(fps*60/bpm);
    let sum=0, normA=0, normB=0;
    for(let i=lag;i<centered.length;i++) {
      const a=centered[i],b=centered[i-lag]; sum+=a*b;normA+=a*a;normB+=b*b;
    }
    const score=sum/Math.sqrt(normA*normB+1e-12);
    scores.push({score,bpm,lag});
    if(score>best.score) best={score,bpm,lag};
  }
  if(best.score < 0.07) return null;
  // One beat is only ~50 frames, so a whole-frame lag is up to 1% off. Comparing beats that are
  // 2, 4 ... 32 apart as well narrows that down.
  const cache=new Map<number,number>();
  const similarity=(lag:number)=>{
    let value=cache.get(lag);
    if(value===undefined) {
      let sum=0,normA=0,normB=0;
      for(let i=lag;i<centered.length;i++){const a=centered[i],b=centered[i-lag];sum+=a*b;normA+=a*a;normB+=b*b;}
      value=sum/Math.sqrt(normA*normB+1e-12);cache.set(lag,value);
    }
    return value;
  };
  let bpm=best.bpm,refined=-1;
  for(let step=-50;step<=50;step++) {
    const candidate=best.bpm*(1+step*0.0004),period=fps*60/candidate;
    let total=0;
    for(const beats of [1,2,4,8,16,32]) {
      const lag=beats*period,whole=Math.floor(lag);
      if(lag>centered.length/2)break;
      total+=similarity(whole)*(1-lag+whole)+similarity(whole+1)*(lag-whole);
    }
    if(total>refined){refined=total;bpm=candidate;}
  }
  // Estimate phase by finding the strongest recurring onset sequence.
  const period=fps*60/bpm;
  let bestPhase=0,phaseScore=-1;
  for(let phase=0;phase<period;phase++) {
    let sum=0;
    for(let at=phase;Math.round(at)<centered.length;at+=period) sum+=centered[Math.round(at)];
    if(sum>phaseScore){phaseScore=sum;bestPhase=phase;}
  }
  const firstBeat=bestPhase/fps;
  const second=scores.filter(s=>Math.abs(s.bpm-best.bpm)>5).reduce((m,s)=>Math.max(m,s.score),0);
  const confidence=Math.max(0,Math.min(1,(best.score-second)*3+best.score*0.35));
  return {bpm:Math.round(bpm*100)/100,confidence,firstBeat,interval:60/bpm};
}
