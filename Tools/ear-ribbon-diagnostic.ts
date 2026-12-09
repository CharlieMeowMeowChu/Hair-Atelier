import type { RibbonGeometryData } from '../src/ribbon-geometry';
import type { EarMesh } from './ear-mesh-diagnostic';

type Point = readonly [number, number, number];

/** Sum counts intersecting input triangles; area sums their clipped surface areas. */
export interface EarRibbonIntersection {
  readonly intersectingTriangles: number;
  readonly summedInsideAreaSquareMeters: number;
}

/**
 * Clip actual visible ribbon triangles against a closed convex ear mesh.
 * A 0.1 µm interior margin excludes numerical touching, matching the existing
 * centreline diagnostic. This does not handle arbitrary non-convex meshes.
 */
export function measureEarRibbon(mesh: RibbonGeometryData, ear: EarMesh): EarRibbonIntersection {
  const { positions, indices } = mesh;
  if (positions.length % 3 || indices.length % 3) throw new Error('Invalid ribbon geometry');
  const point = (index: number): Point => {
    const k = index * 3;
    if (!Number.isSafeInteger(index) || k < 0 || k + 2 >= positions.length ||
        !Number.isFinite(positions[k]) || !Number.isFinite(positions[k + 1]) || !Number.isFinite(positions[k + 2])) {
      throw new Error('Invalid ribbon vertex');
    }
    return [positions[k], positions[k + 1], positions[k + 2]];
  };
  let intersectingTriangles = 0;
  let summedInsideAreaSquareMeters = 0;
  for (let i = 0; i < indices.length; i += 3) {
    let polygon: Point[] = [point(indices[i]), point(indices[i + 1]), point(indices[i + 2])];
    for (const { normal, offset } of ear.planes) {
      if (!polygon.length) break;
      const distance = (v: Point) => normal.x * v[0] + normal.y * v[1] + normal.z * v[2] + offset + 1e-7;
      const clipped: Point[] = [];
      for (let j = 0; j < polygon.length; j += 1) {
        const a = polygon[j], b = polygon[(j + 1) % polygon.length];
        const da = distance(a), db = distance(b);
        if (da <= 0) clipped.push(a);
        if ((da < 0 && db > 0) || (da > 0 && db < 0)) {
          const t = da / (da - db);
          clipped.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]), a[2] + t * (b[2] - a[2])]);
        }
      }
      polygon = clipped;
    }
    if (polygon.length < 3) continue;
    const a = polygon[0];
    let area = 0;
    for (let j = 1; j + 1 < polygon.length; j += 1) {
      const b = polygon[j], c = polygon[j + 1];
      const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
      const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
      area += Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
    }
    // A line or point touching the clipped volume has no rendered area.
    if (area > 1e-20) {
      intersectingTriangles += 1;
      summedInsideAreaSquareMeters += area;
    }
  }
  return { intersectingTriangles, summedInsideAreaSquareMeters };
}
