import type { HairCollisionSample } from './head-collision';
import { buildRibbonGeometryData, type RibbonGeometryData } from './ribbon-geometry';
import type { EllipsoidCollider } from './head-collision';

/** Clip the original triangles, preserving their actual surface and diagonal. */
export function buildVisibleRibbon(samples: readonly HairCollisionSample[], length: number, width: number, collider: EllipsoidCollider): RibbonGeometryData {
  const full = buildRibbonGeometryData(samples.map((sample) => sample.point), width, collider, samples.map((sample) => sample.s));
  type Vertex = { p: [number, number, number]; s: number };
  const positions: number[] = [];
  const indices: number[] = [];
  const vertex = (index: number): Vertex => ({ p: [full.positions[index * 3], full.positions[index * 3 + 1], full.positions[index * 3 + 2]], s: samples[full.sampleIndices?.[index] ?? Math.floor(index / 2)].s });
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
    for (const item of polygon) positions.push(...item.p);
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
  return { positions: vertices, indices: new Uint32Array(indices) };
}
