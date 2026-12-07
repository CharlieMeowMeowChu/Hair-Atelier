import type { Vec3 } from './hair-core';
import type { EllipsoidCollider } from './head-collision';

export interface RibbonGeometryData {
  readonly positions: Float32Array;
  readonly indices: Uint32Array;
  /** Present when a narrower outgoing segment needs a separate start pair. */
  readonly sampleIndices?: Uint32Array;
}

const epsilon = 1e-10;

function subtract(left: Vec3, right: Vec3): Vec3 {
  return [left[0] - right[0], left[1] - right[1], left[2] - right[2]];
}

function add(left: Vec3, right: Vec3): Vec3 {
  return [left[0] + right[0], left[1] + right[1], left[2] + right[2]];
}

function scale(value: Vec3, amount: number): Vec3 {
  return [value[0] * amount, value[1] * amount, value[2] * amount];
}

function dot(left: Vec3, right: Vec3): number {
  return left[0] * right[0] + left[1] * right[1] + left[2] * right[2];
}

function cross(left: Vec3, right: Vec3): Vec3 {
  return [
    left[1] * right[2] - left[2] * right[1],
    left[2] * right[0] - left[0] * right[2],
    left[0] * right[1] - left[1] * right[0],
  ];
}

function normalize(value: Vec3, fallback: Vec3): Vec3 {
  const valueLength = Math.hypot(value[0], value[1], value[2]);
  return valueLength > epsilon ? scale(value, 1 / valueLength) : fallback;
}

function tangentAt(points: readonly Vec3[], index: number): Vec3 {
  // Use the incoming segment so editing the following interval does not
  // rotate the ribbon at an otherwise unchanged boundary.
  for (let previous = index - 1; previous >= 0; previous -= 1) {
    const direction = subtract(points[index], points[previous]);
    if (Math.hypot(...direction) > epsilon) return normalize(direction, [0, -1, 0]);
  }
  for (let next = index + 1; next < points.length; next += 1) {
    const direction = subtract(points[next], points[index]);
    if (Math.hypot(...direction) > epsilon) return normalize(direction, [0, -1, 0]);
  }
  return [0, -1, 0];
}

function fallbackSide(tangent: Vec3): Vec3 {
  const reference: Vec3 = Math.abs(tangent[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  return normalize(cross(tangent, reference), [0, 0, 1]);
}

function transportSide(previousSide: Vec3, tangent: Vec3): Vec3 {
  const projected = subtract(previousSide, scale(tangent, dot(previousSide, tangent)));
  return normalize(projected, fallbackSide(tangent));
}

/**
 * Derives a narrow, camera-independent ribbon from sampled guide points.
 * The ribbon is render-only; the GuideStrand centreline stays authoritative.
 */
export function buildRibbonGeometryData(points: readonly Vec3[], widthMeters: number, collider?: EllipsoidCollider, sampleS?: readonly number[]): RibbonGeometryData {
  if (points.length < 2 || !Number.isFinite(widthMeters) || widthMeters <= 0) {
    return { positions: new Float32Array(), indices: new Uint32Array() };
  }
  const halfWidth = widthMeters / 2;
  const sides: Vec3[] = [];
  let side = fallbackSide(tangentAt(points, 0));
  for (let index = 0; index < points.length; index += 1) {
    if (index > 0) side = transportSide(side, tangentAt(points, index));
    sides.push(side);
  }
  // For any point on a centreline segment, minRadius * (normalised
  // distance - 1) is a conservative lower bound on distance to the head.
  // Limiting both endpoint offsets to that bound protects the whole triangle.
  const segmentWidths = Array.from({ length: points.length - 1 }, () => halfWidth);
  let taperedRoot = false;
  let taperedRootWidth = 0;
  if (collider) {
    const normalized = (p: Vec3): Vec3 => [
      (p[0] - collider.center[0]) / collider.radii[0],
      (p[1] - collider.center[1]) / collider.radii[1],
      (p[2] - collider.center[2]) / collider.radii[2],
    ];
    for (let i = 0; i < points.length - 1; i += 1) {
      const a = normalized(points[i]);
      const delta = subtract(normalized(points[i + 1]), a);
      const denominator = dot(delta, delta);
      const t = denominator > epsilon ? Math.max(0, Math.min(1, -dot(a, delta) / denominator)) : 0;
      const distance = Math.hypot(...add(a, scale(delta, t)));
      const safe = Math.max(0, Math.min(...collider.radii) * (distance - 1) - 0.000001);
      segmentWidths[i] = Math.min(halfWidth, safe);
    }
    const root = points[0];
    const distance = Math.hypot(...normalized(root));
    const validS = sampleS && sampleS.length === points.length && sampleS.every((s, index) =>
      Number.isFinite(s) && (index === 0 || s > sampleS[index - 1]));
    if (validS && distance >= 1 - 1e-8) {
      const normal = normalize([
        (root[0] - collider.center[0]) / (collider.radii[0] ** 2),
        (root[1] - collider.center[1]) / (collider.radii[1] ** 2),
        (root[2] - collider.center[2]) / (collider.radii[2] ** 2),
      ], [0, 1, 0]);
      const surfaceRoot = add(collider.center, scale(subtract(root, collider.center), 1 / distance));
      const rootWidth = Math.min(halfWidth, Math.max(0, Math.min(...collider.radii) * (distance - 1) - 0.000001));
      // Use the same material-coordinate taper even when a later edit adds
      // samples. Only widen a segment when every candidate vertex lies beyond
      // the scalp's supporting plane; convexity then protects the triangle.
      const rootS = sampleS[0], taperLength = 0.01;
      const safeTaperWidth = (index: number): number | undefined => {
        const desired = rootWidth + (halfWidth - rootWidth) * Math.min(1, Math.max(0, (sampleS[index] - rootS) / taperLength));
        const outward = dot(normal, subtract(points[index], surfaceRoot));
        const inwardComponent = Math.abs(dot(normal, sides[index]));
        if (index === 0) return outward - desired * inwardComponent >= -1e-8 ? desired : undefined;
        if (outward < 0) return undefined;
        // Shrink continuously as the safe plane approaches the centreline,
        // instead of switching the whole fan on/off at a numeric threshold.
        const safe = inwardComponent > 0 ? (outward * (1 - 1e-6)) / inwardComponent : halfWidth;
        return Math.min(desired, safe);
      };
      for (let index = 0; rootWidth < halfWidth && index < points.length - 1 && sampleS[index] < rootS + taperLength; index += 1) {
        const startWidth = safeTaperWidth(index), endWidth = safeTaperWidth(index + 1);
        if (startWidth === undefined || endWidth === undefined) break;
        segmentWidths[index] = endWidth;
        if (index === 0) { taperedRoot = true; taperedRootWidth = rootWidth; }
      }
    }
  }
  const positions: number[] = [];
  for (let index = 0; index < points.length; index += 1) {
    const width = taperedRoot && index === 0 ? taperedRootWidth : segmentWidths[Math.max(0, index - 1)];
    const left = add(points[index], scale(sides[index], width));
    const right = subtract(points[index], scale(sides[index], width));
    positions.push(...left, ...right);
  }
  const sampleIndices = Array.from({ length: points.length * 2 }, (_, index) => Math.floor(index / 2));
  const narrowPairs = new Map<number, number>();
  for (let index = 0; index < points.length - 1; index += 1) {
    const previousWidth = segmentWidths[Math.max(0, index - 1)];
    if (segmentWidths[index] < previousWidth) {
      // Both pairs lie on the same cross-section; the smaller pair is a
      // subset of the preceding edge and cannot widen an unsafe segment.
      const vertex = positions.length / 3;
      const offset = scale(sides[index], segmentWidths[index]);
      positions.push(...add(points[index], offset), ...subtract(points[index], offset));
      sampleIndices.push(index, index);
      narrowPairs.set(index, vertex);
    }
  }
  const triangles: number[] = [];
  for (let index = 0; index < points.length - 1; index += 1) {
    const start = narrowPairs.get(index) ?? index * 2;
    const end = (index + 1) * 2;
    triangles.push(start, start + 1, end);
    const nextNarrow = narrowPairs.get(index + 1);
    if (nextNarrow === undefined) triangles.push(start + 1, end + 1, end);
    else {
      // Split only the original end-edge triangle, sharing the narrower
      // vertices with the next segment while retaining the same surface.
      triangles.push(start + 1, end + 1, nextNarrow + 1,
        start + 1, nextNarrow + 1, nextNarrow,
        start + 1, nextNarrow, end);
    }
  }
  return { positions: new Float32Array(positions), indices: new Uint32Array(triangles), ...(sampleIndices.length > points.length * 2 ? { sampleIndices: new Uint32Array(sampleIndices) } : {}) };
}
