import { describe, expect, it } from 'vitest';
import { largestChordExcess } from './strand-stretch';

describe('sampled strand chord excess', () => {
  it('detects excess between non-adjacent points even when each point is finite', () => {
    const result = largestChordExcess([
      { s: 0, point: [0, 0, 0] },
      { s: 0.1, point: [0.15, 0, 0] },
      { s: 0.2, point: [0.3, 0, 0] },
    ]);
    expect(result?.startS).toBe(0);
    expect(result?.endS).toBe(0.2);
    expect(result?.excess).toBeCloseTo(0.1, 12);
  });

  it('recognises an unstretched bend and does not need two points', () => {
    const points = [
      { s: 0, point: [0, 0, 0] as const },
      { s: 1, point: [1, 0, 0] as const },
      { s: 2, point: [1, 1, 0] as const },
    ];
    expect(largestChordExcess(points)?.excess).toBeCloseTo(0, 12);
    expect(largestChordExcess(points.slice(0, 1))).toBeUndefined();
  });

  it('rejects non-finite or unordered inputs rather than hiding a bad measurement', () => {
    expect(() => largestChordExcess([{ s: 0, point: [NaN, 0, 0] }])).toThrow();
    expect(() => largestChordExcess([{ s: 0, point: [0, 0, 0] }, { s: 0, point: [0, 0, 0] }])).toThrow();
  });
});
