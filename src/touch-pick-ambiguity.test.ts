import { describe, expect, it } from 'vitest';
import { BufferGeometry, Line, LineBasicMaterial, Raycaster, Vector3 } from 'three';

function candidates(points: Vector3[], camera: Vector3, target: Vector3) {
  const line = new Line(new BufferGeometry().setFromPoints(points), new LineBasicMaterial());
  line.updateMatrixWorld(true);
  const ray = new Raycaster(camera, target.clone().sub(camera).normalize());
  ray.params.Line = { threshold: 0.014 };
  return { ray, hits: ray.intersectObject(line) };
}

describe('touch tolerance ambiguity', () => {
  it('a straight guide can have a deeper segment much closer to the touch ray', () => {
    const points = Array.from({ length: 31 }, (_, i) => new Vector3(.08, .12 - i * .01, .3));
    const { ray, hits } = candidates(points, new Vector3(0, .05, 1.35), new Vector3(.08, .03, .3));
    expect(hits.length).toBeGreaterThan(1);
    const closestToRay = [...hits].sort((a, b) => ray.ray.distanceSqToPoint(a.point) - ray.ray.distanceSqToPoint(b.point))[0];
    expect(hits[0].point.y).toBeCloseTo(.04, 5);
    expect(closestToRay.point.y).toBeCloseTo(.03, 5);
    expect(hits[0].distance).toBeLessThan(closestToRay.distance);
  });

  it('adjacent segments of one guide can overlap in screen space but differ by 5 cm in depth', () => {
    const points = [new Vector3(.010, 0, .4), new Vector3(.007, 0, .35), new Vector3(.004, 0, .3)];
    const { ray, hits } = candidates(points, new Vector3(0, 0, 1.35), new Vector3(0, 0, 0));
    expect(hits).toHaveLength(2);
    expect(hits[0].index).toBe(0);
    expect(hits[1].index).toBe(1);
    expect(hits[1].distance - hits[0].distance).toBeCloseTo(.05, 5);
    expect(ray.ray.distanceSqToPoint(hits[1].point)).toBeLessThan(ray.ray.distanceSqToPoint(hits[0].point));
  });
});
