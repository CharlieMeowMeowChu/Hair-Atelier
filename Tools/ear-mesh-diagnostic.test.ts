import { describe, expect, it } from 'vitest';
import { DoubleSide, Mesh, MeshBasicMaterial, Raycaster, SphereGeometry, Vector3 } from 'three';
import { demoEarMesh, earPenetrationRanges } from './ear-mesh-diagnostic';

describe('diagnosing hair centreline intersections with the demo ear mesh', () => {
  const ear = demoEarMesh('right');
  it('detects a segment entirely inside the ear', () => {
    const ranges = earPenetrationRanges([
      { s: 0.1, point: [0.218, 0.025, 0] },
      { s: 0.2, point: [0.219, 0.025, 0] },
    ], ear);
    expect(ranges).toEqual([{ startS: 0.1, endS: 0.2 }]);
  });

  it('finds and merges material ranges across a complete crossing', () => {
    const ranges = earPenetrationRanges([
      { s: 0, point: [0.168, 0.025, 0] },
      { s: 0.05, point: [0.218, 0.025, 0] },
      { s: 0.1, point: [0.268, 0.025, 0] },
    ], ear);
    expect(ranges).toHaveLength(1);
    expect(ranges[0].startS).toBeCloseTo(0.0221, 5);
    expect(ranges[0].endS).toBeCloseTo(0.0779, 5);
  });

  it('agrees with ray intersections against the actual transformed triangles', () => {
    const geometry = new SphereGeometry(0.045, 16, 12);
    const material = new MeshBasicMaterial({ side: DoubleSide });
    const mesh = new Mesh(geometry, material);
    mesh.scale.set(0.62, 1, 0.5);
    mesh.position.set(0.218, 0.025, 0);
    mesh.updateMatrixWorld(true);
    const origin = new Vector3(0.168, 0.031, 0.004);
    const ray = new Raycaster(origin, new Vector3(1, 0, 0));
    const hits = ray.intersectObject(mesh).map((hit) => hit.distance).sort((a, b) => a - b);
    const ranges = earPenetrationRanges([
      { s: 0, point: [origin.x, origin.y, origin.z] },
      { s: 0.1, point: [origin.x + 0.1, origin.y, origin.z] },
    ], ear);
    expect(hits).toHaveLength(2);
    expect(ranges).toHaveLength(1);
    // The diagnostic deliberately shrinks the mesh interior by 0.1 µm.
    expect(ranges[0].startS).toBeCloseTo(hits[0], 6);
    expect(ranges[0].endS).toBeCloseTo(hits[1], 6);
    geometry.dispose();
    material.dispose();
  });

  it('does not report a nearby segment or a tangent touching the mesh', () => {
    for (const y of [0.025 + 0.045 + 0.0001, 0.025 + 0.045]) {
      expect(earPenetrationRanges([
        { s: 0, point: [0.168, y, 0] },
        { s: 0.1, point: [0.268, y, 0] },
      ], ear)).toEqual([]);
    }
  });

  it('excludes the documented 0.1 micrometre interior boundary margin', () => {
    const samples = (inside: number) => [
      { s: 0, point: [0.218 - 1e-9, 0.025 + 0.045 - inside, 0] as const },
      { s: 0.1, point: [0.218 + 1e-9, 0.025 + 0.045 - inside, 0] as const },
    ];
    expect(earPenetrationRanges(samples(0.05e-6), ear)).toEqual([]);
    expect(earPenetrationRanges(samples(0.25e-6), ear)).toEqual([{ startS: 0, endS: 0.1 }]);
  });

  it('uses the correct transformed left ear and rejects invalid coordinates', () => {
    const line = [{ s: 0, point: [-0.268, 0.025, 0] as const }, { s: 0.1, point: [-0.168, 0.025, 0] as const }];
    expect(earPenetrationRanges(line, demoEarMesh('left'))).toHaveLength(1);
    expect(earPenetrationRanges(line, ear)).toEqual([]);
    expect(() => earPenetrationRanges([{ s: 1, point: [0, 0, 0] }, { s: 0, point: [0, 0, 0] }], ear)).toThrow();
  });
});
