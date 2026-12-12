// Isolated numerical probe only; not imported by the game or a device test.
import { createDemoHairState,HairEditor,pointAt,type GuideStrand } from '../src/hair-core';
import { constrainHairSamples,type HairCollisionSample } from '../src/head-collision';
import { route } from './experimental-length-preserving-route';
import {largestChordExcess} from './strand-stretch';
import {buildVisibleRibbon} from '../src/visible-ribbon';
import {measureEarRibbon} from './ear-ribbon-diagnostic';
import {demoEarMesh} from './ear-mesh-diagnostic';
import {Triangle,Vector3} from 'three';
const h={center:[0,0,0] as const,radii:[.22,.2464,.2024] as const,clearance:.018};const ears=[demoEarMesh('left'),demoEarMesh('right')];
const raw=(strand:GuideStrand)=>{const x={...strand,length:strand.maximumLength};return Array.from({length:Math.floor(strand.maximumLength/.005)+1},(_,i)=>({s:i*.005,point:pointAt(x,i*.005)}));};
const stats=(v:HairCollisionSample[])=>{let mx=0,min=Infinity,tot=0;for(let i=1;i<v.length;i++){const a=new Vector3(...v[i-1].point),b=new Vector3(...v[i].point),d=b.clone().sub(a);tot+=d.length(); const p=a.clone().divide(new Vector3(...h.radii)),q=b.clone().divide(new Vector3(...h.radii)).sub(p),t=q.lengthSq()?Math.max(0,Math.min(1,-p.dot(q)/q.lengthSq())):0;min=Math.min(min,p.addScaledVector(q,t).length());if(i>1){const z=a.clone().sub(new Vector3(...v[i-2].point));if(z.length()&&d.length())mx=Math.max(mx,z.angleTo(d)*180/Math.PI)}}return {len:tot*1000,maxAngle:mx,minNorm:min,excess:largestChordExcess(v)?.excess}};
const mesh=(v:HairCollisionSample[],length:number)=>{const g=buildVisibleRibbon(v,length,.006,h);let norm=Infinity;for(let i=0;i<g.indices.length;i+=3){const vv=(n:number)=>new Vector3().fromArray(g.positions,g.indices[i+n]*3).divide(new Vector3(...h.radii));norm=Math.min(norm,new Triangle(vv(0),vv(1),vv(2)).closestPointToPoint(new Vector3(),new Vector3()).length())}return {head:norm,ear:ears.map(e=>measureEarRibbon(g,e).intersectingTriangles),tris:g.indices.length/3}};
const e=new HairEditor(createDemoHairState());const s=()=>e.exportState().strands.find(x=>x.id==='B')!;const one={startS:.0626313972962089,endS:.2379668114101514,radius:.005386066944338381,pitch:.08174311732873321,phase:4.418418175869282,direction:-1 as const};const two={startS:.06720586784556508,endS:.1265956902145408,radius:.0064791213558055465,pitch:.05420470895245671,phase:.5540611636257,direction:1 as const};
e.curlRange('B',one);const before=s();e.curlRange('B',two);const after=s();for(const [name,strand] of [['before',before],['after',after]] as const){const r=raw(strand),old=constrainHairSamples(r,h),candidate=route(r,h);console.log(JSON.stringify({name,raw:stats(r),old:stats(old),candidate:stats(candidate),mesh:mesh(candidate,strand.length)}))}
for(const strand of createDemoHairState().strands){const r=raw(strand),p=route(r,h);console.log(JSON.stringify({id:strand.id,raw:stats(r),candidate:stats(p),mesh:mesh(p,strand.length)}))}
