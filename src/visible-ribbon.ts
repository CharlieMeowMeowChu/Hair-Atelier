import type { HairCollisionSample } from './head-collision';
import { buildRibbonGeometryData, type RibbonGeometryData } from './ribbon-geometry';
import type { EllipsoidCollider } from './head-collision';

/** Keep the cut segment and its following segment, which determines the seam. */
function visibleWindow(samples: readonly HairCollisionSample[], length: number): readonly HairCollisionSample[] {
  if (samples.length < 3 || !Number.isFinite(length)) return samples;
  let firstAfter = -1;
  let firstDistinct = -1;
  const root = samples[0].point;
  for (let index = 0; index < samples.length; index += 1) {
    const sample = samples[index];
    // The full sequence controls whether the scalp taper is enabled. Do not
    // truncate malformed coordinates and inadvertently change that behavior.
    if (!Number.isFinite(sample.s) || (index > 0 && sample.s <= samples[index - 1].s)) return samples;
    if (firstAfter < 0 && sample.s > length) firstAfter = index;
    // The root frame searches forward for the first spatially distinct point.
    if (firstDistinct < 0 && index > 0 && Math.hypot(
      sample.point[0] - root[0], sample.point[1] - root[1], sample.point[2] - root[2],
    ) > 1e-10) firstDistinct = index;
  }
  if (firstAfter < 0) return samples;
  const end = Math.min(samples.length, Math.max(firstAfter + 2, firstDistinct + 2));
  if (end === samples.length) return samples;
  // Every non-root tangent in the retained window must have a distinct
  // earlier point. Distance from the root proves this cheaply; if it does
  // not, retain the full tail so tangentAt can search forward past the cut.
  // A point may be close to the root but far from another near-root point.
  for (let index = 1; index < end; index += 1) {
    const point = samples[index].point;
    const distance = Math.hypot(point[0] - root[0], point[1] - root[1], point[2] - root[2]);
    if (!Number.isFinite(distance) || distance <= 1e-10) return samples;
  }
  return samples.slice(0, end);
}

/** Clip the original triangles, preserving their actual surface and diagonal. */
export function buildVisibleRibbon(samples: readonly HairCollisionSample[], length: number, width: number, collider: EllipsoidCollider, includeMaterialS: true): RibbonGeometryData & { materialS: Float64Array };
export function buildVisibleRibbon(samples: readonly HairCollisionSample[], length: number, width: number, collider: EllipsoidCollider, includeMaterialS?: false): RibbonGeometryData;
export function buildVisibleRibbon(samples: readonly HairCollisionSample[], length: number, width: number, collider: EllipsoidCollider, includeMaterialS = false): RibbonGeometryData & { materialS?: Float64Array } {
  const window = visibleWindow(samples, length);
  const full = buildRibbonGeometryData(window.map((sample) => sample.point), width, collider, window.map((sample) => sample.s));
  type Vertex = { p: [number, number, number]; s: number };
  const positions: number[] = [];
  const indices: number[] = [];
  const materialS: number[] | undefined = includeMaterialS ? [] : undefined;
  const vertex = (index: number): Vertex => ({ p: [full.positions[index * 3], full.positions[index * 3 + 1], full.positions[index * 3 + 2]], s: window[full.sampleIndices?.[index] ?? Math.floor(index / 2)].s });
  for (let i = 0; i < full.indices.length; i += 3) {
    const triangle = [vertex(full.indices[i]), vertex(full.indices[i + 1]), vertex(full.indices[i + 2])];
    const polygon: Vertex[] = [];
    for (let j = 0; j < triangle.length; j += 1) {
      const a = triangle[j], b = triangle[(j + 1) % triangle.length];
      const insideA = a.s <= length, insideB = b.s <= length;
      if (insideA) polygon.push(a);
      if (insideA !== insideB && a.s !== length && b.s !== length) {
        const t = (length - a.s) / (b.s - a.s);
        polygon.push({ s: length, p: [a.p[0] + (b.p[0] - a.p[0]) * t, a.p[1] + (b.p[1] - a.p[1]) * t, a.p[2] + (b.p[2] - a.p[2]) * t] });
      }
    }
    if (polygon.length < 3) continue;
    const start = positions.length / 3;
    for (const item of polygon) { positions.push(...item.p); materialS?.push(item.s); }
    for (let j = 1; j + 1 < polygon.length; j += 1) indices.push(start, start + j, start + j + 1);
  }
  const vertices = new Float32Array(positions);
  let kept = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i] * 3, b = indices[i + 1] * 3, c = indices[i + 2] * 3;
    const abX = vertices[b] - vertices[a], abY = vertices[b + 1] - vertices[a + 1], abZ = vertices[b + 2] - vertices[a + 2];
    const acX = vertices[c] - vertices[a], acY = vertices[c + 1] - vertices[a + 1], acZ = vertices[c + 2] - vertices[a + 2];
    const x = abY * acZ - abZ * acY, y = abZ * acX - abX * acZ, z = abX * acY - abY * acX;
    const areaSquared = x * x + y * y + z * z;
    // Check the actual Float32 positions sent to WebGL: a narrow root or
    // clipped boundary can collapse during conversion even if doubles differ.
    // Zero-area triangles contribute no surface and cause NaN in geometric
    // queries; remove only those triangles, without moving any vertices.
    if (!Number.isFinite(areaSquared)) throw new Error('Non-finite ribbon triangle');
    if (areaSquared > 0) {
      indices[kept++] = indices[i];
      indices[kept++] = indices[i + 1];
      indices[kept++] = indices[i + 2];
    }
  }
  indices.length = kept;
  return { positions: vertices, indices: new Uint32Array(indices), ...(materialS ? { materialS: new Float64Array(materialS) } : {}) };
}
