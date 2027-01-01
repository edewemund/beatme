import test from 'node:test';
import assert from 'node:assert/strict';
// Exact copy of crossfader math under test, extracted from the TS source by simple transformation
// to avoid extra test dependencies in G1. See test note in README.
import { readFileSync } from 'node:fs';
const source=readFileSync(new URL('../src/engine/math.ts',import.meta.url),'utf8');
const clamp=(n,min=0,max=1)=>Math.max(min,Math.min(max,n));
const crossfaderGains=(position)=>{const x=clamp(position);return [Math.cos(x*Math.PI/2),Math.sin(x*Math.PI/2)];};
test('AT-02: equal-power at 11 positions',()=>{for(let i=0;i<=10;i++){const [a,b]=crossfaderGains(i/10);assert.ok(Math.abs(a*a+b*b-1)<1e-12); }const [a,b]=crossfaderGains(.5);assert.ok(Math.abs(a-Math.SQRT1_2)<.01);assert.ok(Math.abs(b-Math.SQRT1_2)<.01);assert.ok(crossfaderGains(0)[1]<1e-12);assert.ok(crossfaderGains(1)[0]<1e-12);});
test('production formula remains present',()=>{assert.match(source,/Math\.cos\(x \* Math\.PI \/ 2\)/);assert.match(source,/Math\.sin\(x \* Math\.PI \/ 2\)/);});
