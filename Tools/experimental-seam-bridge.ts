// EXPERIMENT ONLY: never imported by the game. A finite geometric probe is not
// proof of collision safety, continuity, persistence, or device performance.
// Build: ./node_modules/.bin/esbuild Tools/experimental-seam-bridge.ts --bundle --platform=node --format=cjs --outfile=/tmp/hair-seam-bridge.cjs
// Run: node /tmp/hair-seam-bridge.cjs
import { Line3, Ray, Triangle, Vector3 } from 'three';
import { createDemoHairState, HairEditor } from '../src/hair-core';
import type { HairCollisionSample } from '../src/head-collision';
import { buildRibbonGeometryData } from '../src/ribbon-geometry';
import { buildVisibleRibbon } from '../src/visible-ribbon';
import { sample, solve } from './experimental-local-pose-core';
import { head } from './experimental-transport-metrics';

type Point2 = [number, number];
const coordinateTolerance = 1e-8; // Probe tolerance, not a product acceptance limit.

function fullGeometry(path: readonly HairCollisionSample[]) {
  return buildRibbonGeometryData(path.map((value) => value.point), .006, head, path.map((value) => value.s));
}

// Preserve the original triangle diagonal by clipping each face at material s.
function clippedTriangles(path: readonly HairCollisionSample[], s: number, above: boolean): Triangle[] {
  const geometry = fullGeometry(path), result: Triangle[] = [];
  type Vertex = { point: Vector3; s: number };
  const vertex = (index: number): Vertex => ({
    point: new Vector3().fromArray(geometry.positions, index * 3),
    s: path[geometry.sampleIndices?.[index] ?? Math.floor(index / 2)].s,
  });
  for (let i = 0; i < geometry.indices.length; i += 3) {
    const source = [vertex(geometry.indices[i]), vertex(geometry.indices[i + 1]), vertex(geometry.indices[i + 2])];
    const polygon: Vertex[] = [];
    for (let j = 0; j < 3; j += 1) {
      const a = source[j], b = source[(j + 1) % 3];
      const insideA = above ? a.s >= s : a.s <= s, insideB = above ? b.s >= s : b.s <= s;
      if (insideA) polygon.push(a);
      if (insideA !== insideB && a.s !== s && b.s !== s) {
        polygon.push({ s, point: a.point.clone().lerp(b.point, (s - a.s) / (b.s - a.s)) });
      }
    }
    for (let j = 1; j + 1 < polygon.length; j += 1) {
      const triangle = new Triangle(polygon[0].point, polygon[j].point, polygon[j + 1].point);
      if (triangle.getArea() > 0) result.push(triangle);
    }
  }
  return result;
}

function boundary(path: readonly HairCollisionSample[], s: number): Vector3[] {
  const geometry = fullGeometry(path), result: Vector3[] = [];
  const point = (index: number) => new Vector3().fromArray(geometry.positions, index * 3);
  const material = (index: number) => path[geometry.sampleIndices?.[index] ?? Math.floor(index / 2)].s;
  for (let i = 0; i < geometry.indices.length; i += 3) {
    for (let j = 0; j < 3; j += 1) {
      const left = geometry.indices[i + j], right = geometry.indices[i + (j + 1) % 3];
      const a = material(left), b = material(right);
      if (Math.abs(a - s) < 1e-12) result.push(point(left));
      if ((a < s && b > s) || (a > s && b < s)) result.push(point(left).lerp(point(right), (s - a) / (b - a)));
    }
  }
  return result.filter((value, i) => !result.slice(0, i).some((prior) => prior.distanceToSquared(value) < 1e-16));
}

function orderedBoundary(points: Vector3[]): Vector3[] {
  let left = 0, right = 1, longest = 0;
  for (let i = 0; i < points.length; i += 1) for (let j = i + 1; j < points.length; j += 1) {
    const distance = points[i].distanceToSquared(points[j]);
    if (distance > longest) { longest = distance; left = i; right = j; }
  }
  const origin = points[left], direction = points[right].clone().sub(origin);
  return points.slice().sort((a, b) => a.clone().sub(origin).dot(direction) - b.clone().sub(origin).dot(direction));
}

function bridgeTriangles(oldPoints: Vector3[], newPoints: Vector3[]): Triangle[] {
  const old = orderedBoundary(oldPoints), next = orderedBoundary(newPoints);
  if (old[0].distanceTo(next[0]) + old.at(-1)!.distanceTo(next.at(-1)!) >
      old[0].distanceTo(next.at(-1)!) + old.at(-1)!.distanceTo(next[0])) next.reverse();
  const result: Triangle[] = [];
  let i = 0, j = 0;
  while (i < old.length - 1 || j < next.length - 1) {
    if (i < old.length - 1 && (j === next.length - 1 || old[i + 1].distanceToSquared(next[j]) <= old[i].distanceToSquared(next[j + 1]))) {
      result.push(new Triangle(old[i], old[i + 1], next[j])); i += 1;
    } else { result.push(new Triangle(old[i], next[j + 1], next[j])); j += 1; }
  }
  return result;
}

function distance(point: Vector3, triangle: Triangle): number {
  if (triangle.getArea() > 1e-12) return triangle.closestPointToPoint(point, new Vector3()).distanceTo(point);
  return Math.min(...[[triangle.a, triangle.b], [triangle.b, triangle.c], [triangle.c, triangle.a]].map(([a, b]) =>
    a.distanceToSquared(b) < 1e-20 ? a.distanceTo(point) : new Line3(a, b).closestPointToPoint(point, true, new Vector3()).distanceTo(point)));
}

function surfaceSamples(triangle: Triangle): Vector3[] {
  const { a, b, c } = triangle;
  return [a, b, c, a.clone().add(b).multiplyScalar(.5), b.clone().add(c).multiplyScalar(.5),
    c.clone().add(a).multiplyScalar(.5), a.clone().add(b).add(c).multiplyScalar(1 / 3)];
}

function directedSurfaceDistance(source: Triangle[], target: Triangle[]): number {
  if (!source.length || !target.length) return Infinity;
  let maximum = 0;
  for (const triangle of source) for (const point of surfaceSamples(triangle)) {
    maximum = Math.max(maximum, Math.min(...target.map((other) => distance(point, other))));
  }
  return maximum;
}

function visibleTriangles(path: readonly HairCollisionSample[], s: number): Triangle[] {
  const geometry = buildVisibleRibbon(path, s, .006, head), result: Triangle[] = [];
  const point = (index: number) => new Vector3().fromArray(geometry.positions, index * 3);
  for (let i = 0; i < geometry.indices.length; i += 3) {
    result.push(new Triangle(point(geometry.indices[i]), point(geometry.indices[i + 1]), point(geometry.indices[i + 2])));
  }
  return result;
}

function sharedWinding(a: Triangle, b: Triangle): 'same' | 'opposite' | undefined {
  const left = [[a.a, a.b], [a.b, a.c], [a.c, a.a]], right = [[b.a, b.b], [b.b, b.c], [b.c, b.a]];
  for (const [x, y] of left) for (const [u, v] of right) {
    if (x.distanceTo(u) < 1e-7 && y.distanceTo(v) < 1e-7) return 'same';
    if (x.distanceTo(v) < 1e-7 && y.distanceTo(u) < 1e-7) return 'opposite';
  }
  return undefined;
}

function nonSharedCrossings(source: Triangle[], target: Triangle[], shared: Vector3[]): number {
  let count = 0;
  const seam = shared.length >= 2 ? orderedBoundary(shared) : shared;
  for (const triangle of source) for (const face of target) {
    for (const [x, y] of [[triangle.a, triangle.b], [triangle.b, triangle.c], [triangle.c, triangle.a]]) {
      const direction = y.clone().sub(x), length = direction.length();
      if (length < 1e-12) continue;
      const hit = new Ray(x, direction.divideScalar(length)).intersectTriangle(face.a, face.b, face.c, false, new Vector3());
      const onSeam = hit && (seam.length === 1 ? hit.distanceTo(seam[0]) < coordinateTolerance :
        seam.slice(1).some((end, i) => new Line3(seam[i], end).closestPointToPoint(hit, true, new Vector3()).distanceTo(hit) < coordinateTolerance));
      if (hit && !onSeam && hit.distanceTo(x) <= length + 1e-9 && distance(hit, face) < coordinateTolerance) { count += 1; break; }
    }
  }
  return count;
}

// Project near-coplanar triangles to their dominant plane and clip their convex
// polygons. This detects positive-area overlap only within stated tolerances.
function coplanarOverlap(a: Triangle, b: Triangle): number {
  const normal = a.getNormal(new Vector3()), other = b.getNormal(new Vector3());
  if (normal.lengthSq() < .5 || other.lengthSq() < .5 || Math.abs(normal.dot(other)) < 1 - 1e-9) return 0;
  if (Math.max(...[b.a, b.b, b.c].map((point) => Math.abs(point.clone().sub(a.a).dot(normal)))) > coordinateTolerance) return 0;
  const components = [Math.abs(normal.x), Math.abs(normal.y), Math.abs(normal.z)];
  const axis = components.indexOf(Math.max(...components));
  const project = (point: Vector3): Point2 => axis === 0 ? [point.y, point.z] : axis === 1 ? [point.x, point.z] : [point.x, point.y];
  const cross = (u: Point2, v: Point2, w: Point2) => (v[0] - u[0]) * (w[1] - u[1]) - (v[1] - u[1]) * (w[0] - u[0]);
  const clip = [project(b.a), project(b.b), project(b.c)], orientation = Math.sign(cross(clip[0], clip[1], clip[2]));
  if (!orientation) return 0;
  let polygon: Point2[] = [project(a.a), project(a.b), project(a.c)];
  for (let i = 0; i < 3; i += 1) {
    const v = clip[i], w = clip[(i + 1) % 3], result: Point2[] = [];
    for (let j = 0; j < polygon.length; j += 1) {
      const x = polygon[j], y = polygon[(j + 1) % polygon.length];
      const dx = orientation * cross(v, w, x), dy = orientation * cross(v, w, y);
      const insideX = dx >= -1e-18, insideY = dy >= -1e-18;
      if (insideX) result.push(x);
      if (insideX !== insideY) {
        const t = dx / (dx - dy);
        result.push([x[0] + (y[0] - x[0]) * t, x[1] + (y[1] - x[1]) * t]);
      }
    }
    polygon = result;
    if (polygon.length < 3) return 0;
  }
  let area = 0;
  for (let i = 0; i < polygon.length; i += 1) area += polygon[i][0] * polygon[(i + 1) % polygon.length][1] - polygon[i][1] * polygon[(i + 1) % polygon.length][0];
  return Math.abs(area) / 2;
}

function positiveAreaOverlaps(a: Triangle[], b: Triangle[]): number {
  return a.reduce((count, face) => count + b.filter((other) => coplanarOverlap(face, other) > 1e-15).length, 0);
}

function minHeadDistance(triangle: Triangle): number {
  const radii = new Vector3(...head.radii);
  const scaled = new Triangle(triangle.a.clone().divide(radii), triangle.b.clone().divide(radii), triangle.c.clone().divide(radii));
  return scaled.getArea() > 1e-15 ? scaled.closestPointToPoint(new Vector3(), new Vector3()).length() : Infinity;
}

type ProbeResult = { reason: string; spanMm?: number; minHead?: number; angleDegrees?: number; centerChordMm?: number; centerExcessMm?: number };
function tryBridge(old: HairCollisionSample[], next: HairCollisionSample[], start: number, length: number, ordinal: number): ProbeResult {
  const oldSurface = clippedTriangles(old, start, false), oldBoundary = boundary(old, start);
  const target = next.filter((value) => value.s > start + 1e-9 && value.s <= length)[ordinal];
  if (!target || oldBoundary.length < 2 || oldBoundary.length > 5 || !oldSurface.length) return { reason: 'old-boundary-unavailable' };
  const newBoundary = boundary(next, target.s);
  if (newBoundary.length < 2 || newBoundary.length > 5) return { reason: 'new-boundary-unavailable' };
  let bridge = bridgeTriangles(oldBoundary, newBoundary);
  const suffix = clippedTriangles(next, target.s, true);
  const oldWinding = bridge.flatMap((face) => oldSurface.map((other) => sharedWinding(face, other)).filter(Boolean));
  const newWinding = bridge.flatMap((face) => suffix.map((other) => sharedWinding(face, other)).filter(Boolean));
  if (oldWinding.length !== oldBoundary.length - 1 || newWinding.length !== newBoundary.length - 1) return { reason: 'unmatched-boundary' };
  if (oldWinding.every((value) => value === 'same') && newWinding.every((value) => value === 'same')) {
    bridge = bridge.map((face) => new Triangle(face.a, face.c, face.b));
  } else if (!oldWinding.every((value) => value === 'opposite') || !newWinding.every((value) => value === 'opposite')) {
    return { reason: 'inconsistent-winding' };
  }
  if (bridge.some((face) => !Number.isFinite(face.getArea()) || face.getArea() < 1e-14)) return { reason: 'degenerate-face' };
  const minimum = Math.min(...bridge.map(minHeadDistance));
  if (minimum < 1 - 1e-6) return { reason: 'head-intersection', minHead: minimum };
  let intersections = nonSharedCrossings(bridge, oldSurface, oldBoundary) + nonSharedCrossings(oldSurface, bridge, oldBoundary) +
    nonSharedCrossings(bridge, suffix, newBoundary) + nonSharedCrossings(suffix, bridge, newBoundary) +
    positiveAreaOverlaps(bridge, oldSurface) + positiveAreaOverlaps(bridge, suffix);
  const internalAngles: number[] = [];
  for (let i = 0; i < bridge.length; i += 1) for (let j = i + 1; j < bridge.length; j += 1) {
    const shared = [bridge[i].a, bridge[i].b, bridge[i].c].filter((point) =>
      [bridge[j].a, bridge[j].b, bridge[j].c].some((other) => other.distanceTo(point) < coordinateTolerance));
    const winding = sharedWinding(bridge[i], bridge[j]);
    if (winding === 'same') return { reason: 'internal-winding' };
    if (winding === 'opposite') internalAngles.push(bridge[i].getNormal(new Vector3()).angleTo(bridge[j].getNormal(new Vector3())) * 180 / Math.PI);
    intersections += nonSharedCrossings([bridge[i]], [bridge[j]], shared) + nonSharedCrossings([bridge[j]], [bridge[i]], shared) +
      Number(coplanarOverlap(bridge[i], bridge[j]) > 1e-15);
  }
  if (intersections) return { reason: 'surface-intersection' };
  const adjacent = [...oldSurface, ...suffix].filter((face) => bridge.some((other) => sharedWinding(face, other)));
  const angles = bridge.flatMap((face) => adjacent.filter((other) => sharedWinding(face, other)).map((other) =>
    face.getNormal(new Vector3()).angleTo(other.getNormal(new Vector3())) * 180 / Math.PI));
  const angleDegrees = Math.max(0, ...angles, ...internalAngles);
  const oldOrdered = orderedBoundary(oldBoundary), newOrdered = orderedBoundary(newBoundary);
  const oldCenter = oldOrdered[0].clone().add(oldOrdered.at(-1)!).multiplyScalar(.5);
  const newCenter = newOrdered[0].clone().add(newOrdered.at(-1)!).multiplyScalar(.5);
  const centerChordMm = oldCenter.distanceTo(newCenter) * 1000, spanMm = (target.s - start) * 1000;
  const centerExcessMm = centerChordMm - spanMm;
  // Diagnostic red flag, not a product gate or a smoothness guarantee.
  if (angleDegrees > 90) return { reason: 'sharp-fold', spanMm, minHead: minimum, angleDegrees, centerChordMm, centerExcessMm };
  return { reason: 'no-intersection-detected', spanMm, minHead: minimum, angleDegrees, centerChordMm, centerExcessMm };
}

type TaggedVertex = { point: Vector3; s: number };
type TaggedFace = [TaggedVertex, TaggedVertex, TaggedVertex];

function taggedFaces(path: HairCollisionSample[]): TaggedFace[] {
  const geometry = fullGeometry(path), result: TaggedFace[] = [];
  const vertex = (index: number): TaggedVertex => ({
    point: new Vector3().fromArray(geometry.positions, index * 3),
    s: path[geometry.sampleIndices?.[index] ?? Math.floor(index / 2)].s,
  });
  for (let i = 0; i < geometry.indices.length; i += 3) {
    result.push([vertex(geometry.indices[i]), vertex(geometry.indices[i + 1]), vertex(geometry.indices[i + 2])]);
  }
  return result;
}

function clipTagged(input: TaggedFace[], cut: number, above = false): TaggedFace[] {
  const output: TaggedFace[] = [];
  for (const face of input) {
    const polygon: TaggedVertex[] = [];
    for (let j = 0; j < 3; j += 1) {
      const a = face[j], b = face[(j + 1) % 3];
      const insideA = above ? a.s >= cut : a.s <= cut, insideB = above ? b.s >= cut : b.s <= cut;
      if (insideA) polygon.push(a);
      if (insideA !== insideB && a.s !== cut && b.s !== cut) {
        polygon.push({ s: cut, point: a.point.clone().lerp(b.point, (cut - a.s) / (b.s - a.s)) });
      }
    }
    for (let j = 1; j + 1 < polygon.length; j += 1) {
      const triangle: TaggedFace = [polygon[0], polygon[j], polygon[j + 1]];
      if (new Triangle(...triangle.map((item) => item.point) as [Vector3, Vector3, Vector3]).getArea() > 0) output.push(triangle);
    }
  }
  return output;
}

function untag(input: TaggedFace[]): Triangle[] {
  return input.map((face) => new Triangle(face[0].point, face[1].point, face[2].point));
}

function taggedBridge(bridge: Triangle[], old: Vector3[], next: Vector3[], start: number, end: number): TaggedFace[] {
  const tag = (point: Vector3): TaggedVertex => {
    const oldDistance = Math.min(...old.map((other) => other.distanceTo(point)));
    const nextDistance = Math.min(...next.map((other) => other.distanceTo(point)));
    if (Math.min(oldDistance, nextDistance) > 1e-7) throw new Error('Bridge vertex has no material coordinate');
    return { point, s: oldDistance < nextDistance ? start : end };
  };
  return bridge.map((triangle) => [tag(triangle.a), tag(triangle.b), tag(triangle.c)]);
}

// Check the complete visible mesh, including non-adjacent old/old, old/new,
// new/new and bridge faces. Results remain limited by numeric tolerances.
function selfIntersections(surface: Triangle[]): number {
  const bounds = surface.map((triangle) => {
    const points = [triangle.a, triangle.b, triangle.c];
    return [0, 1, 2].flatMap((axis) => [Math.min(...points.map((point) => point.getComponent(axis))),
      Math.max(...points.map((point) => point.getComponent(axis)))]);
  });
  let count = 0;
  for (let i = 0; i < surface.length; i += 1) for (let j = i + 1; j < surface.length; j += 1) {
    const a = bounds[i], b = bounds[j];
    if ([0, 1, 2].some((axis) => a[2 * axis] > b[2 * axis + 1] + coordinateTolerance || b[2 * axis] > a[2 * axis + 1] + coordinateTolerance)) continue;
    const left = surface[i], right = surface[j];
    const shared = [left.a, left.b, left.c].filter((point) =>
      [right.a, right.b, right.c].some((other) => point.distanceTo(other) < coordinateTolerance));
    count += Number(nonSharedCrossings([left], [right], shared) + nonSharedCrossings([right], [left], shared) > 0 || coplanarOverlap(left, right) > 1e-15);
  }
  return count;
}

function verifyRetainedMesh(old: HairCollisionSample[], next: HairCollisionSample[], start: number, length: number, ordinal: number) {
  const target = next.filter((value) => value.s > start + 1e-9 && value.s <= length)[ordinal].s;
  const oldBoundary = boundary(old, start), newBoundary = boundary(next, target);
  const oldFaces = clipTagged(taggedFaces(old), start), newFaces = clipTagged(taggedFaces(next), target, true);
  let bridge = bridgeTriangles(oldBoundary, newBoundary);
  const winding = bridge.flatMap((face) => untag(oldFaces).map((other) => sharedWinding(face, other)).filter(Boolean));
  if (winding.every((value) => value === 'same')) bridge = bridge.map((face) => new Triangle(face.a, face.c, face.b));
  const full = [...oldFaces, ...taggedBridge(bridge, oldBoundary, newBoundary, start, target), ...newFaces];
  const crossings = selfIntersections(untag(clipTagged(full, length)));
  const cuts = [start * .53, start + (target - start) * .37, Math.min(length - .001, target + .0043)]
    .filter((cut) => cut > 0 && cut < length);
  const comparisons = cuts.map((cut) => {
    const clipped = clipTagged(full, cut), grown = clipTagged(full, length);
    const regrownClipped = clipTagged(grown, cut);
    const retained = untag(clipTagged(clipped, Math.min(cut, start)));
    const original = untag(clipTagged(taggedFaces(old), Math.min(cut, start)));
    const prefixMm = Math.max(directedSurfaceDistance(retained, original), directedSurfaceDistance(original, retained)) * 1000;
    const cutFaces = untag(clipped), regrownFaces = untag(regrownClipped);
    const cutVsRegrowMm = Math.max(directedSurfaceDistance(cutFaces, regrownFaces), directedSurfaceDistance(regrownFaces, cutFaces)) * 1000;
    return { cut, prefixMm, cutVsRegrowMm };
  });
  return { start, target, ordinal, selfIntersections: crossings, comparisons };
}

let seed = 0x6c4d289;
const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
const firstReasons: Record<string, number> = {}, unresolved: unknown[] = [], acceptedByOrdinal = [0, 0, 0, 0, 0];
const retainedMeshChecks: unknown[] = [];
const retainedCases = new Set(['A:1', 'B:9', 'D:4']);
let worstAngle: unknown;
let anglesOver90 = 0;
let firstSharpFold: unknown;
let maximumCenterExcessMm = 0, centerExcessCases = 0, worstCenterExcess: unknown;
let fallbackCount = 0, maximumSpanMm = 0, minimumHead = Infinity, maximumDirectedAngle = 0, maxPrefixSurfaceMm = 0;
const started = performance.now();
for (const id of ['A', 'B', 'C', 'D']) for (let i = 0; i < 50; i += 1) {
  const editor = new HairEditor(createDemoHairState()), strand = () => editor.exportState().strands.find((value) => value.id === id)!;
  const first = { startS: .04 + random() * .025, endS: .22 + random() * .06, radius: .025, pitch: .08,
    phase: .3, direction: (random() < .5 ? -1 : 1) as -1 | 1 };
  if (!editor.curlRange(id, first).changed) throw new Error('First curl failed');
  const before = strand(), start = .001 + random() * .11, end = Math.min(.26, start + .02 + random() * .09);
  const second = { startS: start, endS: end, radius: .025, pitch: .08, phase: .3,
    direction: (random() < .5 ? -1 : 1) as -1 | 1 };
  if (!editor.curlRange(id, second).changed) throw new Error('Second curl failed');
  const after = strand();
  random(); // Match the existing matrix seed sequence.
  const old = solve(sample(before), 150, .1);
  const next = solve(sample(after, [...old.filter((value) => value.s <= start).map((value) => value.s), start]), 150, .1, { samples: old, end: start });
  const retained = clippedTriangles(old, start, false), original = visibleTriangles(old, start);
  const surfaceMm = Math.max(directedSurfaceDistance(retained, original), directedSurfaceDistance(original, retained)) * 1000;
  maxPrefixSurfaceMm = Math.max(maxPrefixSurfaceMm, surfaceMm);
  if (!Number.isFinite(surfaceMm) || surfaceMm > .5) { unresolved.push({ id, i, reason: 'prefix-surface', surfaceMm }); continue; }
  const firstResult = tryBridge(old, next, start, after.length, 0);
  firstReasons[firstResult.reason] = (firstReasons[firstResult.reason] ?? 0) + 1;
  let selected = firstResult;
  const attempts = [firstResult];
  if (firstResult.reason === 'sharp-fold') { anglesOver90 += 1; firstSharpFold ??= { id, i, start, first, second, ...firstResult }; }
  let ordinal = 0;
  if (selected.reason !== 'no-intersection-detected') fallbackCount += 1;
  while (selected.reason !== 'no-intersection-detected' && ordinal < 4) {
    ordinal += 1;
    selected = tryBridge(old, next, start, after.length, ordinal);
    attempts.push(selected);
  }
  if (selected.reason !== 'no-intersection-detected') { unresolved.push({ id, i, start, first, second, attempts }); continue; }
  acceptedByOrdinal[ordinal] += 1;
  if (retainedCases.has(`${id}:${i}`)) retainedMeshChecks.push({ id, i, ...verifyRetainedMesh(old, next, start, after.length, ordinal) });
  maximumSpanMm = Math.max(maximumSpanMm, selected.spanMm!);
  minimumHead = Math.min(minimumHead, selected.minHead!);
  if (selected.centerExcessMm! > 1e-6) centerExcessCases += 1;
  if (selected.centerExcessMm! > maximumCenterExcessMm) {
    maximumCenterExcessMm = selected.centerExcessMm!;
    worstCenterExcess = { id, i, start, first, second, ordinal, ...selected };
  }
  if (selected.angleDegrees! > maximumDirectedAngle) {
    maximumDirectedAngle = selected.angleDegrees!;
    worstAngle = { id, i, start, first, second, fallback: firstResult !== selected, ...selected };
  }
}
console.log(JSON.stringify({ status: 'EXPERIMENT_ONLY', cases: 200, firstReasons, fallbackCount, acceptedByOrdinal, unresolved,
  maximumSpanMm, minimumHead, maximumDirectedAngle, anglesOver90, firstSharpFold, worstAngle, maxPrefixSurfaceMm,
  maximumCenterExcessMm, centerExcessCases, worstCenterExcess,
  retainedMeshChecks, elapsedMs: performance.now() - started,
  limitations: 'Finite sampled inputs and floating tolerances only. Cut/grow checks assume the same complete in-memory mesh is retained; no actual saved pose, resimulation, Undo/Redo, ear collision, picking or device performance was tested.' }));
