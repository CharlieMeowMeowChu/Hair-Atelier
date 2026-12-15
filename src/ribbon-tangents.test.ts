import { describe, expect, it } from 'vitest';
import type { Vec3 } from './hair-core';
import { ribbonTangentLookup } from './ribbon-tangents';

// Reference is the original nearest-distinct-point rule, independent of the
// accelerated search: prefer the nearest prior point, then the next one.
function reference(points: readonly Vec3[], index: number): Vec3 {
  const difference = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const normalize = (value: Vec3): Vec3 => {
    const length = Math.hypot(value[0], value[1], value[2]);
    return length > 1e-10
      ? [value[0] * (1 / length), value[1] * (1 / length), value[2] * (1 / length)]
      : [0, -1, 0];
  };
  for (let previous = index - 1; previous >= 0; previous -= 1) {
    const delta = difference(points[index], points[previous]);
    if (Math.hypot(...delta) > 1e-10) return normalize(delta);
  }
  for (let next = index + 1; next < points.length; next += 1) {
    const delta = difference(points[next], points[index]);
    if (Math.hypot(...delta) > 1e-10) return normalize(delta);
  }
  return [0, -1, 0];
}

function matchesReference(points: readonly Vec3[]): void {
  const tangent = ribbonTangentLookup(points);
  for (let index = 0; index < points.length; index += 1) {
    expect(tangent(index)).toEqual(reference(points, index));
  }
}

describe('ribbon tangent lookup', () => {
  it('uses the same backward priority, forward fallback and final fallback with repeated points', () => {
    matchesReference([[0, 0, 0], [0, 0, 0], [1, 0, 0], [1, 0, 0], [1, 1, 0], [1, 1, 0]]);
    matchesReference(Array.from({ length: 300 }, () => [0.1, 0.2, 0.3] as Vec3));
    matchesReference([...Array.from({ length: 160 }, () => [0, 0, 0] as Vec3), [0, 1, 0]]);
    matchesReference([[0, 1, 0], ...Array.from({ length: 160 }, () => [0, 0, 0] as Vec3)]);
  });

  it('respects the strict 1e-10 distance boundary and Euclidean distance', () => {
    const eps = 1e-10;
    matchesReference([[0, 0, 0], [eps, 0, 0], [eps * (1 + 1e-12), 0, 0], [eps * (1 - 1e-12), 0, 0], [eps / Math.SQRT2, eps / Math.SQRT2, 0], [eps, eps, 0]]);
    const boundary: Vec3[] = [[0, 0, 0], ...Array.from({ length: 180 }, (_, i) => [eps * (1 + (i % 3 - 1) * 1e-12), 0, 0] as Vec3), [0, 3 * eps, 0]];
    matchesReference(boundary);
  });

  it('matches exact nearest-point choices as near-identical points drift within and across blocks', () => {
    const points: Vec3[] = Array.from({ length: 850 }, (_, i) => [
      0.1 + i * 3e-13,
      0.2 + Math.sin(i / 37) * 5e-11,
      0.3 + Math.cos(i / 31) * 2e-11,
    ]);
    matchesReference(points);
    matchesReference([...points].reverse());
  });

  it('matches randomized clusters and interruptions using a fixed seed', () => {
    let seed = 0x3d60cf;
    const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 0x100000000; };
    const points: Vec3[] = [];
    let anchor: Vec3 = [0, 0, 0];
    for (let index = 0; index < 1000; index += 1) {
      if (index % 170 === 0) anchor = [random(), random(), random()];
      const factor = index % 13 === 0 ? 2e-10 : 1e-11;
      points.push([anchor[0] + (random() - 0.5) * factor, anchor[1] + (random() - 0.5) * factor, anchor[2] + (random() - 0.5) * factor]);
    }
    matchesReference(points);
  });

  it('matches the linear reference for circular clusters across padded blocks', () => {
    // 1,031 points use 33 blocks: the index tree pads to 64 blocks. Both
    // circles straddle the strict 1e-10 diameter boundary.
    for (const radius of [4.9e-11, 5e-11, 5.1e-11]) {
      const points: Vec3[] = Array.from({ length: 1031 }, (_, i) => {
        const angle = (i % 36) * 2 * Math.PI / 36;
        return [radius * Math.cos(angle), 0.5, radius * Math.sin(angle)];
      });
      matchesReference(points);
      matchesReference([...points].reverse());
    }
  });

  it('falls back to the linear reference around non-finite and overflowing sphere bounds', () => {
    const radius = 4.9e-11;
    const cluster: Vec3[] = Array.from({ length: 323 }, (_, i) => {
      const angle = i * 2 * Math.PI / 31;
      return [radius * Math.cos(angle), 0.5, radius * Math.sin(angle)];
    });
    // Include non-finite values in partial and full blocks, as well as
    // finite endpoints whose midpoint would overflow.
    cluster[33] = [NaN, 0.5, 0];
    cluster[160] = [Infinity, 0.5, 0];
    cluster[288] = [-Infinity, 0.5, 0];
    cluster[322] = [1e308, -1e308, Number.MIN_VALUE];
    matchesReference(cluster);
    matchesReference([...cluster].reverse());
  });

  it('preserves original handling of non-finite values and large finite coordinates', () => {
    const edge: Vec3[] = [[NaN, 0, 0], [0, Infinity, 0], [0, Infinity, 0], [0, -Infinity, 0], [0, 0, 0], [1e300, -1e300, 0], [1e300, -1e300, 0]];
    matchesReference(edge);
    matchesReference([...Array.from({ length: 80 }, () => [1e300, -1e300, 0] as Vec3), [NaN, 0, 0], [1e300, -1e300, 1e285]]);
  });
});
