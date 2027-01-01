import { analyseMusic } from './musicAnalysis';
self.onmessage = (event: MessageEvent<{ samples: Float32Array; sampleRate: number }>) => {
  try { self.postMessage({ ok:true, features:analyseMusic(event.data.samples,event.data.sampleRate) }); }
  catch(e) { self.postMessage({ok:false,error:e instanceof Error?e.message:'Analysis failed'}); }
};
