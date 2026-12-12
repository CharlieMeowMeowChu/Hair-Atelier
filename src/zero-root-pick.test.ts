import { BufferGeometry, Group, Line, LineBasicMaterial, Mesh, MeshBasicMaterial, Raycaster, SphereGeometry, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { nearestVisibleHairHit } from './occlusion';
import { zeroRootHits } from './zero-root-pick';

function line(points: Vector3[], sampleS: number[]): Line {
  const result = new Line(new BufferGeometry().setFromPoints(points), new LineBasicMaterial());
  result.userData = { sampleS };
  result.updateMatrixWorld(true);
  return result;
}
function rayTo(point: Vector3): Raycaster {
  const origin = new Vector3(0, 0.05, 1.35);
  const result = new Raycaster(origin, point.clone().sub(origin).normalize());
  result.params.Line = { threshold: 0.014 };
  return result;
}

describe('zero-length growth target', () => {
  it('hits the real transformed root and does not create a new line segment', () => {
    const guide = line([new Vector3(0, 0, 0)], [0]);
    guide.position.set(0.1, 0.05, 0.3);
    guide.updateMatrixWorld(true);
    const point = new Vector3(0.1, 0.05, 0.3), ray = rayTo(point);
    const hits = zeroRootHits(ray, [guide]);
    expect(hits).toHaveLength(1);
    expect(hits[0].point.distanceTo(point)).toBeLessThan(1e-12);
    expect(guide.geometry.getAttribute('position').count).toBe(1);
    expect(guide.userData.sampleS).toEqual([0]);
  });

  it('ignores ordinary hair, a distant ray and a root behind the camera', () => {
    const ordinary = line([new Vector3(0, 0.05, 0.3), new Vector3(0, 0.1, 0.3)], [0, 0.05]);
    const far = line([new Vector3(0.2, 0.05, 0.3)], [0]);
    const behind = line([new Vector3(0, 0.05, 2)], [0]);
    const ray = rayTo(new Vector3(0, 0.05, 0.3));
    expect(zeroRootHits(ray, [ordinary, far, behind])).toEqual([]);
  });

  it('supplies actual roots to the same head and ear occlusion test', () => {
    const group = new Group();
    const material = new MeshBasicMaterial();
    const head = new Mesh(new SphereGeometry(0.22, 32, 24), material);
    head.scale.set(1, 1.12, 0.92);
    const ear = new Mesh(new SphereGeometry(0.045, 16, 12), material);
    ear.scale.set(0.62, 1, 0.5);
    ear.position.set(0.218, 0.025, 0);
    group.add(head, ear);
    group.updateMatrixWorld(true);
    for (const [root, expectedHeadHits, expectedEarHits] of [
      [new Vector3(0, 0.05, -0.23), true, false],
      [new Vector3(0.245, 0.025, -0.03), false, true],
    ] as const) {
      const ray = rayTo(root), guide = line([root], [0]), hits = zeroRootHits(ray, [guide]);
      expect(hits).toHaveLength(1);
      expect(ray.intersectObject(head).length > 0).toBe(expectedHeadHits);
      expect(ray.intersectObject(ear).length > 0).toBe(expectedEarHits);
      expect(nearestVisibleHairHit(hits, ray.ray.origin, group)).toBeUndefined();
    }
    const front = new Vector3(0, 0.05, 0.23), ray = rayTo(front);
    expect(nearestVisibleHairHit(zeroRootHits(ray, [line([front], [0])]), ray.ray.origin, group)).toBeDefined();
    head.geometry.dispose(); ear.geometry.dispose(); material.dispose();
  });
});
