// Isolated test only. Not a game collision implementation.
import { Vector3 } from 'three';
import type { EllipsoidCollider,HairCollisionSample } from '../src/head-collision';
export function route(samples: readonly HairCollisionSample[],head: EllipsoidCollider): HairCollisionSample[]{
 if(!samples.length)return [];
 const center=new Vector3(...head.center),r=new Vector3(...head.radii),norm=(v:Vector3)=>v.clone().sub(center).divide(r);
 const rootNorm=norm(new Vector3(...samples[0].point)).length();
 const rootClearance=Math.max(0,Math.min(head.clearance,rootNorm-1));
 const radiusAt=(s:number)=>1+rootClearance+(head.clearance-rootClearance)*Math.max(0,Math.min(1,s/.005));
 const safe=(a:Vector3,b:Vector3,sa:number,sb:number)=>{const p=norm(a),end=norm(b),d=end.clone().sub(p);const t=d.lengthSq()?Math.max(0,Math.min(1,-p.dot(d)/d.lengthSq())):0;return p.addScaledVector(d,t).length()>=radiusAt(sa)-1e-10 && end.length()>=radiusAt(sb)-1e-10};
 const out:HairCollisionSample[]=[samples[0]];
 for(let i=1;i<samples.length;i++){
   const p=new Vector3(...out[i-1].point),v=new Vector3(...samples[i].point).sub(new Vector3(...samples[i-1].point)),d=v.length();
   if(d<1e-14){out.push({s:samples[i].s,point:[p.x,p.y,p.z]});continue;}
   let q=p.clone().add(v);
   if(!safe(p,q,samples[i-1].s,samples[i].s)){
     const n=norm(p).divide(r).normalize(),u=v.clone().divideScalar(d),vertical=u.dot(n);let tangent=u.clone().addScaledVector(n,-vertical);
     if(tangent.lengthSq()<1e-20){if(i>1){tangent=p.clone().sub(new Vector3(...out[i-2].point)).addScaledVector(n,-p.clone().sub(new Vector3(...out[i-2].point)).dot(n));}if(tangent.lengthSq()<1e-20)tangent=new Vector3(Math.abs(n.x)<0.9?1:0,0,Math.abs(n.x)<0.9?0:1).addScaledVector(n,-(Math.abs(n.x)<0.9?n.x:n.z));}
     tangent.normalize();let lo=Math.atan2(vertical,Math.max(0,Math.sqrt(Math.max(0,1-vertical*vertical)))),hi=Math.PI/2;
     for(let iter=0;iter<38;iter++){const m=(lo+hi)/2,dir=tangent.clone().multiplyScalar(Math.cos(m)).addScaledVector(n,Math.sin(m));if(safe(p,p.clone().addScaledVector(dir,d),samples[i-1].s,samples[i].s))hi=m;else lo=m;}
     q=p.clone().addScaledVector(tangent,d*Math.cos(hi)).addScaledVector(n,d*Math.sin(hi));
   }
   out.push({s:samples[i].s,point:[q.x,q.y,q.z]});
 }
 return out;
}
