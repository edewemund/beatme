import type { MusicFeatures } from './musicAnalysis';
const DB='beatme-analysis-v1', STORE='features';
function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve,reject)=>{
    const req=indexedDB.open(DB,1);
    req.onupgradeneeded=()=>{if(!req.result.objectStoreNames.contains(STORE))req.result.createObjectStore(STORE);};
    req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);
  });
}
export async function fileFingerprint(file: File): Promise<string> {
  // Include partial content hash so distinct files with identical names/sizes don't collide.
  const first=await file.slice(0,Math.min(file.size,65536)).arrayBuffer();
  const last=await file.slice(Math.max(0,file.size-65536)).arrayBuffer();
  const combined=new Uint8Array(first.byteLength+last.byteLength);
  combined.set(new Uint8Array(first));combined.set(new Uint8Array(last),first.byteLength);
  const hash=await crypto.subtle.digest('SHA-256',combined);
  return `v2:${file.size}:${file.lastModified}:${Array.from(new Uint8Array(hash)).map(n=>n.toString(16).padStart(2,'0')).join('')}`;
}
export async function readAnalysis(key:string):Promise<MusicFeatures|null> {
  const db=await openDB();
  return new Promise(resolve=>{const tx=db.transaction(STORE,'readonly');const req=tx.objectStore(STORE).get(key);req.onsuccess=()=>resolve(req.result??null);req.onerror=()=>resolve(null);tx.oncomplete=()=>db.close();});
}
export async function writeAnalysis(key:string,value:MusicFeatures):Promise<void> {
  const db=await openDB();
  return new Promise((resolve,reject)=>{const tx=db.transaction(STORE,'readwrite');tx.objectStore(STORE).put(value,key);tx.oncomplete=()=>{db.close();resolve();};tx.onerror=()=>{db.close();reject(tx.error);};});
}
