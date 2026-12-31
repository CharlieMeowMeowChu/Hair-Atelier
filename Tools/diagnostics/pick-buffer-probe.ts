import * as T from 'three';
import { nearestVisiblePixel } from '../../src/pick-buffer-pixel.ts';
import { createDemoHairState } from '../../src/hair-core.ts';
import { fullHairSamples } from '../../src/visible-hair.ts';
import { buildVisibleRibbon } from '../../src/visible-ribbon.ts';
import { materialCoordinateAtSurfaceHit } from '../../src/surface-material.ts';
import { visibleSurfaceHit } from '../../src/visible-surface-hit.ts';
const W=400,H=460, out:any={};
try {
 const renderer = new T.WebGLRenderer({antialias:false,alpha:true});
 renderer.setPixelRatio(1);renderer.setSize(W,H);renderer.outputColorSpace=T.LinearSRGBColorSpace;renderer.toneMapping=T.NoToneMapping;
 const target=new T.WebGLRenderTarget(W,H,{depthBuffer:true,stencilBuffer:false}); target.texture.colorSpace=T.NoColorSpace;
 const scene=new T.Scene(), camera=new T.PerspectiveCamera(35,W/H,.01,10); camera.position.set(0,.05,1.35);camera.lookAt(0,.05,0);camera.updateProjectionMatrix();
 const head=new T.Group();let h=new T.Mesh(new T.SphereGeometry(.22,32,24),new T.MeshBasicMaterial({color:0x000000}));h.scale.set(1,1.12,.92);head.add(h);
 for(const side of [-1,1]) {let ear=new T.Mesh(new T.SphereGeometry(.045,16,12),new T.MeshBasicMaterial({color:0x000000}));ear.scale.set(.62,1,.5);ear.position.set(side*.218,.025,0);head.add(ear);} scene.add(head);
 const collider={center:[0,0,0] as const,radii:[.22,.2464,.2024] as const,clearance:.018};
 const meshes:T.Mesh[]=[];const colors=[0xff0000,0x00ff00,0x0000ff,0xffff00,0xff00ff,0x00ffff];
 for(const [idx,strand] of createDemoHairState().strands.entries()){
 const d=buildVisibleRibbon(fullHairSamples(strand,collider),strand.length,.006,collider,true),g=new T.BufferGeometry();
 g.setAttribute('position',new T.BufferAttribute(d.positions,3));g.setIndex(new T.BufferAttribute(d.indices,1));g.userData.materialS=d.materialS;
 const m=new T.Mesh(g,new T.MeshBasicMaterial({color:colors[idx],side:T.DoubleSide}));m.userData.strandId=strand.id;meshes.push(m);scene.add(m);}
 scene.updateMatrixWorld(true);camera.updateMatrixWorld(true);
 function render(){renderer.setRenderTarget(target);renderer.setClearColor(0,0);renderer.clear(true,true,true);renderer.render(scene,camera);}
 function readAll(){const data=new Uint8Array(W*H*4);renderer.readRenderTargetPixels(target,0,0,W,H,data);return data;}
 function nearest(data:Uint8Array,px:number,py:number,r:number){let best:any=null;for(let y=Math.max(0,Math.floor(py-r));y<=Math.min(H-1,Math.ceil(py+r));y++)for(let x=Math.max(0,Math.floor(px-r));x<=Math.min(W-1,Math.ceil(px+r));x++){
  const i=((H-1-y)*W+x)*4, R=data[i],G=data[i+1],B=data[i+2],A=data[i+3];if(!(R||G||B)||A===0)continue;
  const ds=(x+.5-px)**2+(y+.5-py)**2;if(ds>r*r)continue;if(!best||ds<best.d2)best={x,y,r:R,g:G,b:B,a:A,d2:ds}; }return best;}
 function coord(p:any){const ray=new T.Raycaster();ray.setFromCamera(new T.Vector2((p.x+.5)/W*2-1,1-(p.y+.5)/H*2),camera);const hit=ray.intersectObjects(meshes,false)[0],ob=ray.intersectObject(head,true)[0];if(!hit)return {reason:'raymiss'};if(ob&&ob.distance<hit.distance-1e-7)return {reason:'head'};return{id:hit.object.userData.strandId,s:materialCoordinateAtSurfaceHit(hit,(hit.object as T.Mesh).geometry.userData.materialS),depth:hit.distance};}
 const world=new T.Vector3(-.04252772349864244,.24054181352257728,.03979906663298607).project(camera), px=(world.x+1)*W/2,py=(1-world.y)*H/2;
 const pointerRay=new T.Raycaster();pointerRay.setFromCamera(new T.Vector2(world.x,world.y),camera);
 const direct=visibleSurfaceHit(pointerRay,meshes,head);
 render();let all=readAll();
 const pixel=nearest(all,px,py,3);out.realB={px,py,pixel,direct,scanner:nearestVisiblePixel(all,W,H,{left:0,top:0,right:W,bottom:H},{x:px,y:py},3),coordinate:pixel?coord(pixel):null};
 const readTimes:number[]=[],renderTimes:number[]=[],t=new Uint8Array(33*33*4);
 for(let i=0;i<5;i++){const t0=performance.now();renderer.readRenderTargetPixels(target,180,210,33,33,t);readTimes.push(performance.now()-t0);}
 for(let i=0;i<5;i++){const t0=performance.now();render();renderer.readRenderTargetPixels(target,180,210,33,33,t);renderTimes.push(performance.now()-t0);}
 const summary=(a:number[])=>{a.sort((x,y)=>x-y);return{medianMs:a[Math.floor(a.length*.5)],maxMs:a.at(-1)}};
 out.performance={description:'browser diagnostic; 400x460, 33x33 RGBA8 read; five samples only',read:summary(readTimes),renderAndRead:summary(renderTimes)};
 const s2=new T.Scene(),c2=new T.OrthographicCamera(-1,1,1,-1,.01,10);c2.position.z=3;c2.lookAt(0,0,0);c2.updateProjectionMatrix();
 function rect(cx:number,width:number,z:number,color:number){const m=new T.Mesh(new T.PlaneGeometry(width,.5),new T.MeshBasicMaterial({color,side:T.DoubleSide}));m.position.set(cx,0,z);s2.add(m);return m;}
 const back=rect(.006,.02,0,0x00ff00),front=rect(.006,.02,.1,0xff0000);s2.updateMatrixWorld(true);c2.updateMatrixWorld(true);
 renderer.setRenderTarget(target);renderer.setClearColor(0,0);renderer.clear(true,true,true);renderer.render(s2,c2);let p=readAll();
 const at=(x:number,y:number)=>{let i=((H-1-y)*W+x)*4;return Array.from(p.slice(i,i+4));};
 const x=Math.floor((.006+1)*W/2),y=Math.floor(H/2);let covered=at(x,y);(front.material as T.MeshBasicMaterial).color.setRGB(0,0,0);renderer.setRenderTarget(target);renderer.clear(true,true,true);renderer.render(s2,c2);p=readAll();let occluded=at(x,y);front.position.x=.03;s2.updateMatrixWorld(true);renderer.setRenderTarget(target);renderer.clear(true,true,true);renderer.render(s2,c2);p=readAll();let exposed=at(x,y);
 out.overlap={covered,occluded,exposed,expectCovered:'red',expectOccluded:'opaque black',expectExposed:'green'};
 s2.remove(back,front);const lowColor = new T.Color().setRGB(1/255,2/255,3/255,T.LinearSRGBColorSpace);const low=new T.Mesh(new T.PlaneGeometry(.5,.5),new T.MeshBasicMaterial({color:lowColor,side:T.DoubleSide}));s2.add(low);s2.updateMatrixWorld(true);renderer.setRenderTarget(target);renderer.clear(true,true,true);renderer.render(s2,c2);p=readAll();out.lowId={pixel:at(Math.floor(W/2),Math.floor(H/2)),scanner:nearestVisiblePixel(p,W,H,{left:0,top:0,right:W,bottom:H},{x:W/2+.5,y:H/2+.5},3)};s2.remove(low);
 s2.remove(back,front);rect((2*(100.05)/W)-1,.0002,0,0x0000ff);s2.updateMatrixWorld(true);renderer.setRenderTarget(target);renderer.clear(true,true,true);renderer.render(s2,c2);p=readAll();
 let blue=0;for(let i=0;i<p.length;i+=4)if(p[i+2]>0)blue++;out.thin={widthPixels:.0002*W/2,bluePixels:blue};
 out.capabilities={webgl:renderer.capabilities.isWebGL2,maxTextureSize:renderer.capabilities.maxTextureSize,devicePixelRatio:window.devicePixelRatio};
 renderer.dispose();target.dispose();
} catch(e){out.error=String(e instanceof Error ? e.stack : e)}
document.body.textContent=JSON.stringify(out);
