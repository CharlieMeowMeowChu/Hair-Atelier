import { describe, expect, it } from 'vitest';
import { projectPointToArcSegment } from './line-arc';
import { createDemoHairState, parseHairState, type Vec3 } from './hair-core';
import { canRenderSnapshot } from './runtime-budget';
import { fullHairSamples } from './visible-hair';

describe('rendered line to rest-arc interpolation', () => {
  const segment = { a: [0, 0, 0] as const, b: [0, -2, 0] as const, s0: 0.1, s1: 0.4 };

  it('interpolates rest arc s from an interior rendered point', () => {
    const projection = projectPointToArcSegment([0, -0.5, 0], segment);
    expect(projection.segmentT).toBeCloseTo(0.25, 10);
    expect(projection.s).toBeCloseTo(0.175, 10);
    expect(projection.point).toEqual([0, -0.5, 0]);
  });

  it('clamps a raycast point beyond either rendered endpoint', () => {
    expect(projectPointToArcSegment([0, 1, 0], segment)).toMatchObject({ segmentT: 0, s: 0.1, point: [0, 0, 0] });
    expect(projectPointToArcSegment([0, -3, 0], segment)).toMatchObject({ segmentT: 1, s: 0.4, point: [0, -2, 0] });
  });

  it('handles a degenerate rendered segment without producing a non-finite s', () => {
    const projection = projectPointToArcSegment([2, 3, 4], { a: [1, 1, 1], b: [1, 1, 1], s0: 0.2, s1: 0.4 });
    expect(projection).toEqual({ point: [1, 1, 1], segmentT: 0, s: 0.2 });
  });

  it('maps the midpoint and clamped endpoints of a short nonzero collision segment', () => {
    const head = { center: [0, 0, 0] as const, radii: [0.22, 0.2464, 0.2024] as const, clearance: 0.018 };
    const base = createDemoHairState();
    const strand = { ...base.strands[0], root: [0, 0.25, 0] as const, direction: [0.00001, -1, 0] as const,
      length: 0.3, maximumLength: 0.3, curls: [] };
    const state = { ...base, strands: [strand] };
    expect(parseHairState(JSON.stringify(state))).toBeDefined();
    expect(canRenderSnapshot(state)).toBe(true);
    const samples = fullHairSamples(strand, head);
    const rawA = samples[1], rawB = samples[2];
    // Match the Float32 position buffer used by the actual Three.js line.
    const vertices = new Float32Array([...rawA.point, ...rawB.point]);
    const a: Vec3 = [vertices[0], vertices[1], vertices[2]];
    const b: Vec3 = [vertices[3], vertices[4], vertices[5]];
    const length = Math.hypot(...a.map((v, axis) => v - b[axis]));
    expect(length).toBeGreaterThan(0);
    expect(length).toBeLessThan(1e-6);
    const segment = { a, b, s0: rawA.s, s1: rawB.s };
    const at = (t: number): Vec3 => [a[0] + (b[0] - a[0]) * t,
      a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
    expect(projectPointToArcSegment(at(0.5), segment).s).toBeCloseTo((rawA.s + rawB.s) / 2, 12);
    expect(projectPointToArcSegment(at(-1), segment).s).toBe(rawA.s);
    expect(projectPointToArcSegment(at(2), segment).s).toBe(rawB.s);
  });

  it('projects subnormal finite coordinates without underflowing the squared length', () => {
    const segment = { a: [0, 0, 0] as const, b: [1e-300, 0, 0] as const, s0: 0, s1: 1 };
    expect(projectPointToArcSegment([5e-301, 0, 0], segment).s).toBeCloseTo(0.5, 12);
    expect(projectPointToArcSegment([1e300, 0, 0], segment).s).toBe(1);
    expect(projectPointToArcSegment([-1e300, 0, 0], segment).s).toBe(0);
  });
});
