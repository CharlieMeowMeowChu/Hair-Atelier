import { effectiveCurlIntervals } from './arc-boundaries';
import type { GuideStrand } from './hair-core';

/** Material coordinates use a shared 5 mm grid; tight curls add dyadic points. */
export const baseGridStepMeters = 0.005;
export const maximumGridPoints = 400_001;
const targetSagittaMeters = 0.0001;

/** Return a conservative allocation count, without allocating sample points. */
export function estimatedGridPointCount(strand: GuideStrand, segments: number): number {
  if (!Number.isSafeInteger(segments) || segments < 1) return Infinity;
  let total = segments + 1;
  for (const { curl } of effectiveCurlIntervals(strand)) {
    const subdivision = curlSubdivision(curl.radius, curl.pitch);
    if (!Number.isSafeInteger(subdivision)) return Infinity;
    if (subdivision <= 1) continue;
    const step = baseGridStepMeters / subdivision;
    // Below floating-point resolution, material coordinates cannot be
    // reliably ordered even if the interval itself contains few samples.
    if (step <= Number.EPSILON * Math.max(1, Math.abs(curl.startS), Math.abs(curl.endS)) * 8) return Infinity;
    const first = Math.ceil(curl.startS / step - 1e-8);
    const last = Math.floor(curl.endS / step + 1e-8);
    if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last)) return Infinity;
    // Include both exact boundaries, even if a very short interval contains
    // no lattice points. Duplicates are removed after sorting.
    total += Math.max(0, last - first + 1) + 2;
    if (!Number.isSafeInteger(total) || total > maximumGridPoints) return Infinity;
  }
  return total;
}

function curlSubdivision(radius: number, pitch: number): number {
  const turn = Math.hypot(2 * Math.PI * radius, pitch);
  // 1 - cos(x) <= x²/2. The 8-points-per-turn bound also avoids
  // aliasing a tiny-radius curl into a straight chord.
  const target = Math.min(baseGridStepMeters, turn / 8,
    turn / Math.PI * Math.sqrt(2 * targetSagittaMeters / radius));
  if (!Number.isFinite(target) || target <= 0) return Infinity;
  const exponent = Math.max(0, Math.ceil(Math.log2(baseGridStepMeters / target)));
  return 2 ** exponent;
}

/** Build only after the matching budget check has accepted the same strand. */
export function gridCoordinates(strand: GuideStrand, segments: number): number[] {
  if (estimatedGridPointCount(strand, segments) > maximumGridPoints) throw new Error('Hair sample budget exceeded');
  const positions = Array.from({ length: segments + 1 }, (_, index) => index * baseGridStepMeters);
  for (const { curl } of effectiveCurlIntervals(strand)) {
    const subdivision = curlSubdivision(curl.radius, curl.pitch);
    if (subdivision <= 1) continue;
    const step = baseGridStepMeters / subdivision;
    const first = Math.ceil(curl.startS / step - 1e-8);
    const last = Math.floor(curl.endS / step + 1e-8);
    positions.push(curl.startS, curl.endS);
    for (let index = first; index <= last; index += 1) {
      if (index % subdivision !== 0) positions.push((index / subdivision) * baseGridStepMeters);
    }
  }
  positions.sort((a, b) => a - b);
  // Tolerated neighbouring intervals may contribute the same boundary.
  return positions.filter((position, index) => index === 0 ||
    position - positions[index - 1] > Number.EPSILON * Math.max(1, Math.abs(position)));
}
