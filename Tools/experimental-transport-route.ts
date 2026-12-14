// REJECTED EXPERIMENT: not imported by the game. Local collision bends are
// transported into the downstream frame; this can deform an unselected tail.
import { Quaternion, Vector3 } from 'three';
import type { EllipsoidCollider, HairCollisionSample } from '../src/head-collision';

export function route(samples: readonly HairCollisionSample[], head: EllipsoidCollider, transportFraction: 0.5 | 1): HairCollisionSample[] {
  if (!samples.length) return [];
  const center = new Vector3(...head.center), radii = new Vector3(...head.radii);
  const normalized = (point: Vector3) => point.clone().sub(center).divide(radii);
  const rootDistance = normalized(new Vector3(...samples[0].point)).length();
  const rootClearance = Math.max(0, Math.min(head.clearance, rootDistance - 1));
  const radiusAt = (s: number) => 1 + rootClearance + (head.clearance - rootClearance) * Math.max(0, Math.min(1, s / .005));
  const safe = (a: Vector3, b: Vector3, sa: number, sb: number) => {
    const p = normalized(a), end = normalized(b), delta = end.clone().sub(p);
    const t = delta.lengthSq() ? Math.max(0, Math.min(1, -p.dot(delta) / delta.lengthSq())) : 0;
    return p.addScaledVector(delta, t).length() >= radiusAt(sa) - 1e-10 && end.length() >= radiusAt(sb) - 1e-10;
  };
  const out: HairCollisionSample[] = [samples[0]];
  const frame = new Quaternion();
  for (let i = 1; i < samples.length; i += 1) {
    const p = new Vector3(...out[i - 1].point);
    const v = new Vector3(...samples[i].point).sub(new Vector3(...samples[i - 1].point)).applyQuaternion(frame);
    const length = v.length();
    if (length < 1e-14) { out.push({ s: samples[i].s, point: [p.x, p.y, p.z] }); continue; }
    let q = p.clone().add(v);
    if (!safe(p, q, samples[i - 1].s, samples[i].s)) {
      const normal = normalized(p).divide(radii).normalize(), unit = v.clone().divideScalar(length);
      const vertical = unit.dot(normal);
      let tangent = unit.clone().addScaledVector(normal, -vertical);
      if (tangent.lengthSq() < 1e-20) {
        if (i > 1) {
          const previous = p.clone().sub(new Vector3(...out[i - 2].point));
          tangent = previous.clone().addScaledVector(normal, -previous.dot(normal));
        }
        if (tangent.lengthSq() < 1e-20) {
          const reference = new Vector3(Math.abs(normal.x) < .9 ? 1 : 0, 0, Math.abs(normal.x) < .9 ? 0 : 1);
          tangent = reference.clone().addScaledVector(normal, -reference.dot(normal));
        }
      }
      tangent.normalize();
      let lo = Math.atan2(vertical, Math.max(0, Math.sqrt(Math.max(0, 1 - vertical * vertical)))), hi = Math.PI / 2;
      for (let iteration = 0; iteration < 38; iteration += 1) {
        const angle = (lo + hi) / 2;
        const direction = tangent.clone().multiplyScalar(Math.cos(angle)).addScaledVector(normal, Math.sin(angle));
        if (safe(p, p.clone().addScaledVector(direction, length), samples[i - 1].s, samples[i].s)) hi = angle;
        else lo = angle;
      }
      const chosen = tangent.clone().multiplyScalar(Math.cos(hi)).addScaledVector(normal, Math.sin(hi));
      q = p.clone().addScaledVector(chosen, length);
      frame.premultiply(new Quaternion().slerp(new Quaternion().setFromUnitVectors(unit, chosen), transportFraction)).normalize();
    }
    out.push({ s: samples[i].s, point: [q.x, q.y, q.z] });
  }
  return out;
}
