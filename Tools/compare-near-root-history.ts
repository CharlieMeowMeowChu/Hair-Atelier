// Isolated comparison only; not imported by the game. The candidate duplicates
// the current continuation and collision pipeline but adds a 1.25 mm grid for
// the first 30 mm. Legacy histories are synthetic; no stored data is written.
// Centreline compares equal material coordinates across both paths' knots.
// Ribbon results sample both directions on full visible triangle surfaces:
// vertices, edge midpoints and centroids, not exact Hausdorff distance.
import { Triangle, Vector3 } from 'three';
import { createDemoHairState, parseEditorHistory, pointAt, type GuideStrand } from '../src/hair-core';
import { terminalRecordedCurlIndex } from '../src/arc-boundaries';
import { curlContinuationFrame } from '../src/arc-length';
import { gridCoordinates, baseGridStepMeters } from '../src/curl-sampling-grid';
import { constrainHairSamples, type HairCollisionSample } from '../src/head-collision';
import { fullHairGridSegments, fullHairSamples } from '../src/visible-hair';
import { buildVisibleRibbon } from '../src/visible-ribbon';
const head = {center:[0,0,0] as const,radii:[.22,.2464,.2024] as const,clearance:.018};
function extraSamples(strand:GuideStrand): HairCollisionSample[] {
 const segments=fullHairGridSegments(strand.maximumLength),horizon=segments*baseGridStepMeters, index=terminalRecordedCurlIndex(strand); let curls=strand.curls;
 if(index!==undefined && index===strand.curls.length-1) curls=strand.curls.map((v,i)=>i===index?{...v,endS:horizon}:v);
 else if(index!==undefined){const frame=curlContinuationFrame(strand,strand.maximumLength);if(frame)curls=[...strand.curls,{...strand.curls[index],startS:strand.maximumLength,endS:horizon,frameRoll:frame.roll}];}
 const full={...strand,curls,length:horizon,maximumLength:horizon};const positions=gridCoordinates(full,segments);for(let i=1;i<=24;i++)positions.push(i*.00125);
 positions.sort((a,b)=>a-b); const coords=positions.filter((s,i)=>i===0||s-positions[i-1]>Number.EPSILON*Math.max(1,Math.abs(s)));
 return constrainHairSamples(coords.map(s=>({s,point:pointAt(full,s)})),head);
}
function at(values:HairCollisionSample[],s:number){const n=values.findIndex(v=>v.s>=s);if(n<0)throw new Error('horizon');if(n===0)return values[0].point; const a=values[n-1],b=values[n],t=(s-a.s)/(b.s-a.s);return a.point.map((v,i)=>v+t*(b.point[i]-v));}
function maxCenter(a:HairCollisionSample[],b:HairCollisionSample[],length:number){const ss=[...new Set([0,length,...a.map(x=>x.s).filter(s=>s<length),...b.map(x=>x.s).filter(s=>s<length)])];let max=0,maxAt=0;for(const s of ss){const p=at(a,s),q=at(b,s);const d=Math.hypot(...p.map((x,i)=>x-q[i]));if(d>max){max=d;maxAt=s}}return {mm:max*1000,s:maxAt}}
function meshTriangles(m:ReturnType<typeof buildVisibleRibbon>){const t:Triangle[]=[];for(let i=0;i<m.indices.length;i+=3){const v=(j:number)=>new Vector3().fromArray(m.positions,m.indices[i+j]*3);t.push(new Triangle(v(0),v(1),v(2)))}return t}
function dist(source:Triangle[],target:Triangle[]){let max=0;for(const {a,b,c} of source){for(const p of [a,b,c,a.clone().add(b).multiplyScalar(.5),b.clone().add(c).multiplyScalar(.5),c.clone().add(a).multiplyScalar(.5),a.clone().add(b).add(c).multiplyScalar(1/3)]){let closest=Infinity;for(const t of target)closest=Math.min(closest,t.closestPointToPoint(p,new Vector3()).distanceTo(p));max=Math.max(max,closest)}}return max*1000}
function compare(strand:GuideStrand){const old=fullHairSamples(strand,head),fine=extraSamples(strand), center=maxCenter(old,fine,strand.length),ot=meshTriangles(buildVisibleRibbon(old,strand.length,.006,head)),ft=meshTriangles(buildVisibleRibbon(fine,strand.length,.006,head));return {id:strand.id,center,trianglesOld:ot.length,trianglesFine:ft.length,ribbonMm:ot.length&&ft.length?Math.max(dist(ot,ft),dist(ft,ot)):null}}
const base=createDemoHairState();const output:any[]=[];
for(const s of base.strands)output.push({case:'default',...compare(s)});
for(const version of [1,2,3,4]){
 const curls=[{startS:.009,endS:.10,radius:.025,pitch:.08,phase:.3,direction:-1 as const},{startS:.24,endS:.34,radius:.025,pitch:.08,phase:.9,direction:1 as const,...(version>=3?{orientationMode:'phase-v1' as const}:{}),...(version===4?{frameRoll:.71}:{})}];
 const state={...base,schemaVersion:version,strands:base.strands.map(s=>s.id==='C'?{...s,curls}:s)};
 const input=JSON.stringify({version,current:state,undo:[state],redo:[state]});const parsed=parseEditorHistory(input);if(!parsed)throw new Error('cannot parse v'+version);
 const snapshots=[parsed.current,...parsed.undo,...parsed.redo];const persisted=JSON.stringify(parsed);
 for(const [i,snapshot] of snapshots.entries()){const s=snapshot.strands.find(x=>x.id==='C')!;output.push({case:`v${version}-${i}`,sourceUntouched:input===JSON.stringify({version,current:state,undo:[state],redo:[state]}),...compare(s)})}
 if(JSON.stringify(parsed)!==persisted)throw new Error('comparison mutated parsed history');
}
const terminal = { ...base.strands[2], curls: [{ startS: 0.008, endS: base.strands[2].maximumLength, radius: 0.025, pitch: 0.08, phase: 0.3, direction: 1 as const }] };
output.push({ case: 'v4-terminal-curl', ...compare(terminal) });
console.log(JSON.stringify(output));
