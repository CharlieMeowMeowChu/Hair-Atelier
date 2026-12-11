import type { HairCollisionSample } from '../src/head-collision';

/** Largest excess over material length, amongst the supplied sample pairs. */
export function largestChordExcess(samples: readonly HairCollisionSample[]): {
  startS: number; endS: number; materialLength: number; chordLength: number; excess: number;
} | undefined {
  let largest: ReturnType<typeof largestChordExcess>;
  for (let end = 0; end < samples.length; end += 1) {
    const b = samples[end];
    if (!Number.isFinite(b.s) || !b.point.every(Number.isFinite) || (end > 0 && b.s <= samples[end - 1].s)) {
      throw new Error('Samples must have finite coordinates and increasing material positions');
    }
    for (let start = 0; start < end; start += 1) {
      const a = samples[start];
      const materialLength = b.s - a.s;
      const chordLength = Math.hypot(...b.point.map((value, axis) => value - a.point[axis]));
      const excess = chordLength - materialLength;
      if (!largest || excess > largest.excess) largest = { startS: a.s, endS: b.s, materialLength, chordLength, excess };
    }
  }
  return largest;
}
