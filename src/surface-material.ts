import type { Intersection, Mesh } from 'three';

/** Interpolate material distance on the exact Float32 triangle that was hit. */
export function materialCoordinateAtSurfaceHit(hit: Intersection, materialS: Float64Array): number | undefined {
  const face = hit.face, bary = hit.barycoord;
  const positions = (hit.object as Mesh).geometry?.getAttribute('position');
  if (!face || !bary || !positions || materialS.length !== positions.count) return;
  const weights = [bary.x, bary.y, bary.z];
  const values = [materialS[face.a], materialS[face.b], materialS[face.c]];
  if (!weights.every((w) => Number.isFinite(w) && w >= -1e-6 && w <= 1 + 1e-6) ||
      Math.abs(weights[0] + weights[1] + weights[2] - 1) > 1e-6 ||
      !values.every((value) => Number.isFinite(value) && value >= 0)) return;
  const s = weights[0] * values[0] + weights[1] * values[1] + weights[2] * values[2];
  return Math.max(Math.min(...values), Math.min(Math.max(...values), s));
}
