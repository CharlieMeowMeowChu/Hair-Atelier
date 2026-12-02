// REFLECTION EXPERIMENT ONLY: not imported by the app and not a replacement for the
// production collision layer. See Docs/collision-shape-investigation.md.
import type { Vec3 } from '../src/hair-core';
import type { EllipsoidCollider, HairCollisionSample } from '../src/head-collision';

const epsilon = 1e-8;

export function experimentalConstrainHairSamples(samples: readonly HairCollisionSample[], collider: EllipsoidCollider): HairCollisionSample[] {
  if (!samples.length) return [];
  const [cx, cy, cz] = collider.center;
  const [rx, ry, rz] = collider.radii;
  const normalized = (p: Vec3): Vec3 => [(p[0] - cx) / rx, (p[1] - cy) / ry, (p[2] - cz) / rz];
  const world = (p: Vec3): Vec3 => [cx + p[0] * rx, cy + p[1] * ry, cz + p[2] * rz];
  const radius = 1 + Math.max(0, collider.clearance);
  const first = samples[0];
  const rootVector = normalized(first.point);
  const rootLength = Math.hypot(...rootVector);
  if (rootLength < 1 - epsilon) throw new Error('Hair root is inside the head collider');
  const fallback: Vec3 = rootLength > epsilon ? rootVector.map((v) => v / rootLength) as unknown as Vec3 : [0, 1, 0];
  const project = (point: Vec3): Vec3 => {
    const p = normalized(point);
    const length = Math.hypot(...p);
    if (length >= radius) return point;
    const direction = length > epsilon ? p.map((v) => v / length) as unknown as Vec3 : fallback;
    return world(direction.map((v) => v * radius) as unknown as Vec3);
  };
  const distanceToSegment = (a: Vec3, b: Vec3): number => {
    const p = normalized(a), q = normalized(b);
    const d = q.map((v, i) => v - p[i]);
    const lengthSquared = d.reduce((sum, v) => sum + v * v, 0);
    const t = lengthSquared > epsilon ? Math.max(0, Math.min(1, -p.reduce((sum, v, i) => sum + v * d[i], 0) / lengthSquared)) : 0;
    return Math.hypot(...p.map((v, i) => v + t * d[i]));
  };
  const result: HairCollisionSample[] = [{ s: first.s, point: first.point }];
  const route = (a: HairCollisionSample, b: HairCollisionSample, depth: number): void => {
    if (distanceToSegment(a.point, b.point) >= 1 - epsilon) { result.push(b); return; }
    if (depth >= 24) throw new Error('Unable to route hair segment outside head collider');
    const midpoint: Vec3 = [(a.point[0] + b.point[0]) / 2, (a.point[1] + b.point[1]) / 2, (a.point[2] + b.point[2]) / 2];
    const midpointVector = normalized(midpoint);
    let routedMidpoint = midpoint;
    if (Math.hypot(...midpointVector) < epsilon) {
      const direction = normalized(a.point);
      const length = Math.hypot(...direction);
      const unit = direction.map((v) => v / length);
      const reference = Math.abs(unit[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
      const dot = unit.reduce((sum, v, i) => sum + v * reference[i], 0);
      const perpendicular = reference.map((v, i) => v - dot * unit[i]);
      const perpendicularLength = Math.hypot(...perpendicular);
      routedMidpoint = world(perpendicular.map((v) => v * radius / perpendicularLength) as unknown as Vec3);
    }
    const middle = { s: (a.s + b.s) / 2, point: project(routedMidpoint) };
    route(a, middle, depth + 1);
    route(middle, b, depth + 1);
  };
  let afterCollision = false;
  for (let i = 1; i < samples.length; i += 1) {
    const previous = result[result.length - 1];
    const delta = samples[i].point.map((v, axis) => v - samples[i - 1].point[axis]);
    const length = Math.hypot(...delta);
    let candidate = previous.point.map((v, axis) => v + delta[axis]) as unknown as Vec3;
    const collided = Math.hypot(...normalized(candidate)) < radius && length > epsilon;
    if (collided) {
      afterCollision = true;
      const n = [(previous.point[0] - cx) / (rx * rx), (previous.point[1] - cy) / (ry * ry), (previous.point[2] - cz) / (rz * rz)];
      const nl = Math.hypot(...n);
      const unit = n.map((v) => v / nl);
      const dot = delta.reduce((sum, v, axis) => sum + v * unit[axis], 0);
      let tangent = delta.map((v, axis) => v - Math.min(0, 2 * dot) * unit[axis]);
      let tl = Math.hypot(...tangent);
      if (tl < epsilon) {
        const reference = Math.abs(unit[1]) < 0.9 ? [0, 1, 0] : [0, 0, 1];
        const d = reference.reduce((sum, v, axis) => sum + v * unit[axis], 0);
        tangent = reference.map((v, axis) => v - d * unit[axis]);
        tl = Math.hypot(...tangent);
      }
      if (result.length > 1) {
        const prior = result[result.length - 2].point;
        const last = previous.point.map((v, axis) => v - prior[axis]);
        const normalComponent = last.reduce((sum, v, axis) => sum + v * unit[axis], 0);
        const projectedLast = last.map((v, axis) => v - normalComponent * unit[axis]);
        const lastLength = Math.hypot(...projectedLast);
        if (lastLength > epsilon) {
          const forward = projectedLast.map((v) => v / lastLength);
          const desired = tangent.map((v) => v / tl);
          const alignment = Math.max(-1, Math.min(1, desired.reduce((sum, v, axis) => sum + v * forward[axis], 0)));
          const limit = Math.SQRT1_2;
          if (alignment < limit) {
            let sideways = desired.map((v, axis) => v - alignment * forward[axis]);
            let sidewaysLength = Math.hypot(...sideways);
            if (sidewaysLength < epsilon) {
              sideways = [unit[1] * forward[2] - unit[2] * forward[1], unit[2] * forward[0] - unit[0] * forward[2], unit[0] * forward[1] - unit[1] * forward[0]];
              sidewaysLength = Math.hypot(...sideways);
            }
            tangent = forward.map((v, axis) => v * limit + sideways[axis] / sidewaysLength * limit);
            tl = 1;
          }
        }
      }
      candidate = previous.point.map((v, axis) => v + tangent[axis] * length / tl) as unknown as Vec3;
    }
    if (afterCollision && result.length > 1 && length > epsilon) {
      const prior = result[result.length - 2].point;
      const last = previous.point.map((v, axis) => v - prior[axis]);
      const lastLength = Math.hypot(...last);
      const direction = candidate.map((v, axis) => (v - previous.point[axis]) / length);
      if (lastLength > epsilon) {
        const forward = last.map((v) => v / lastLength);
        const alignment = Math.max(-1, Math.min(1, direction.reduce((sum, v, axis) => sum + v * forward[axis], 0)));
        const limit = Math.SQRT1_2;
        if (alignment < limit) {
          let sideways = direction.map((v, axis) => v - alignment * forward[axis]);
          let sideLength = Math.hypot(...sideways);
          if (sideLength < epsilon) {
            const reference = Math.abs(forward[1]) < 0.9 ? [0, 1, 0] : [0, 0, 1];
            const d = reference.reduce((sum, v, axis) => sum + v * forward[axis], 0);
            sideways = reference.map((v, axis) => v - d * forward[axis]);
            sideLength = Math.hypot(...sideways);
          }
          candidate = previous.point.map((v, axis) => v + length * (forward[axis] * limit + sideways[axis] / sideLength * limit)) as unknown as Vec3;
        } else if (!collided) afterCollision = false;
      }
    }
    route(previous, { s: samples[i].s, point: project(candidate) }, 0);
  }
  return result;
}
