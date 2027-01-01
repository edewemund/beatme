import { estimateBpm } from './bpm';
self.onmessage = (event: MessageEvent<{samples: Float32Array; sampleRate:number}>) => {
  const {samples,sampleRate}=event.data;
  self.postMessage(estimateBpm(samples,sampleRate));
};
