import { describe, expect, it } from 'vitest';
import { demoEarMesh, earPenetrationRanges } from './ear-mesh-diagnostic';
import { measureEarRibbon } from './ear-ribbon-diagnostic';

const right = demoEarMesh('right');
const triangle = (coordinates: number[]) => ({ positions: new Float32Array(coordinates), indices: new Uint32Array([0, 1, 2]) });

describe('visible ribbon against a convex ear mesh', () => {
  it('measures a triangle wholly inside the ear', () => {
    const result = measureEarRibbon(triangle([0.208, 0.015, 0, 0.228, 0.015, 0, 0.218, 0.035, 0]), right);
    expect(result.intersectingTriangles).toBe(1);
    expect(result.summedInsideAreaSquareMeters * 1e6).toBeCloseTo(200, 2);
  });

  it('finds a crossing even when all triangle vertices are outside', () => {
    const result = measureEarRibbon(triangle([0.1, -0.1, 0, 0.34, -0.1, 0, 0.22, 0.2, 0]), right);
    expect(result.intersectingTriangles).toBe(1);
    expect(result.summedInsideAreaSquareMeters).toBeGreaterThan(0.001);
  });

  it('finds a ribbon edge inside when the centreline misses', () => {
    const centerline = [{ s: 0, point: [0.2462, 0.024, 0] as const }, { s: 0.1, point: [0.2462, 0.026, 0] as const }];
    expect(earPenetrationRanges(centerline, right)).toEqual([]);
    const result = measureEarRibbon(triangle([0.2454, 0.024, 0, 0.2462, 0.024, 0, 0.2462, 0.026, 0]), right);
    expect(result.intersectingTriangles).toBe(1);
    expect(result.summedInsideAreaSquareMeters).toBeGreaterThan(0);
  });

  it('ignores a nearby triangle, tangent contact and degenerate geometry', () => {
    for (const y of [0.07, 0.0701]) {
      expect(measureEarRibbon(triangle([0.18, y, -0.01, 0.26, y, -0.01, 0.22, y, 0.01]), right).intersectingTriangles).toBe(0);
    }
    expect(measureEarRibbon(triangle([0.218, 0.025, 0, 0.219, 0.025, 0, 0.22, 0.025, 0]), right).intersectingTriangles).toBe(0);
  });

  it('rejects malformed geometry', () => {
    expect(() => measureEarRibbon({ positions: new Float32Array([0, 0, 0]), indices: new Uint32Array([0, 1, 2]) }, right)).toThrow();
    expect(() => measureEarRibbon({ positions: new Float32Array([NaN, 0, 0]), indices: new Uint32Array([0, 0, 0]) }, right)).toThrow();
  });
});
