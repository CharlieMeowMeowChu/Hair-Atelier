// EXPERIMENT ONLY: not imported by the app. See collision-shape-investigation.md.
import { Quaternion, Vector3 } from 'three';
import { constrainHairSamples, type EllipsoidCollider, type HairCollisionSample } from '../src/head-collision';

/** Try carrying a minimally rotated local frame through collision contacts. */
export function experimentalConstrainHairSamples(samples: readonly HairCollisionSample[], head: EllipsoidCollider, outwardBias = 0): HairCollisionSample[] {
  if (!Number.isFinite(outwardBias) || outwardBias < 0 || outwardBias > 1) throw new Error('Experimental bias must be between 0 and 1');
  if (!samples.length) return [];
  const out = [samples[0]];
  const frame = new Quaternion();
  const desired = new Vector3(), normal = new Vector3(), tangent = new Vector3();
  for (let i = 1; i < samples.length; i += 1) {
    const prior = out[out.length - 1];
    desired.set(
      samples[i].point[0] - samples[i - 1].point[0],
      samples[i].point[1] - samples[i - 1].point[1],
      samples[i].point[2] - samples[i - 1].point[2],
    ).applyQuaternion(frame);
    const length = desired.length();
    if (length < 1e-10) { out.push({ s: samples[i].s, point: prior.point }); continue; }
    let candidate = new Vector3(...prior.point).add(desired);
    const distance = Math.hypot(...head.radii.map((radius, axis) => (candidate.getComponent(axis) - head.center[axis]) / radius));
    if (distance < 1 + Math.max(0, head.clearance)) {
      normal.set(...head.radii.map((radius, axis) => (prior.point[axis] - head.center[axis]) / (radius * radius)) as [number, number, number]).normalize();
      tangent.copy(desired).addScaledVector(normal, -desired.dot(normal));
      if (tangent.lengthSq() < 1e-16) {
        if (out.length > 1) {
          tangent.set(...prior.point).sub(new Vector3(...out[out.length - 2].point));
          tangent.addScaledVector(normal, -tangent.dot(normal));
        }
        if (tangent.lengthSq() < 1e-16) {
          tangent.set(Math.abs(normal.y) < 0.9 ? 0 : 1, Math.abs(normal.y) < 0.9 ? 1 : 0, 0);
          tangent.addScaledVector(normal, -tangent.dot(normal));
        }
      }
      tangent.normalize();
      if (outwardBias > 0) tangent.addScaledVector(normal, outwardBias).normalize();
      const correction = new Quaternion().setFromUnitVectors(desired.clone().normalize(), tangent);
      frame.premultiply(correction).normalize();
      candidate = new Vector3(...prior.point).addScaledVector(tangent, length);
    }
    const routed = constrainHairSamples([prior, { s: samples[i].s, point: [candidate.x, candidate.y, candidate.z] }], head);
    out.push(...routed.slice(1));
  }
  return out;
}
