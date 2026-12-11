// Isolated near-root sampling experiment; it is not imported by the app.
// Fixtures start as straight hair and curls stop before the recorded tip, so
// this does not test continuation, old styled saves, all parameters or devices.
import { Line3, Triangle, Vector3 } from 'three';
import { buildVisibleRibbon } from '../src/visible-ribbon';
import type { RibbonGeometryData } from '../src/ribbon-geometry';
import { createDemoHairState, HairEditor, pointAt, type GuideStrand } from '../src/hair-core';
import { constrainHairSamples, type HairCollisionSample } from '../src/head-collision';
import { baseGridStepMeters, gridCoordinates } from '../src/curl-sampling-grid';
import { fullHairGridSegments } from '../src/visible-hair';

const head = { center: [0, 0, 0] as const, radii: [0.22, 0.2464, 0.2024] as const, clearance: 0.018 };
const extraStep = 0.00125;
const extraEnd = 0.03;

function samples(strand: GuideStrand, fine: boolean): HairCollisionSample[] {
  if (strand.curls.some((curl) => curl.endS === strand.maximumLength)) throw new Error('Terminal curl continuation not modelled');
  const segments = fullHairGridSegments(strand.maximumLength);
  const horizon = segments * baseGridStepMeters;
  const full = { ...strand, length: horizon, maximumLength: horizon };
  const coordinates = gridCoordinates(full, segments);
  if (fine) for (let i = 1; i * extraStep <= extraEnd + 1e-10; i += 1) coordinates.push(i * extraStep);
  coordinates.sort((a, b) => a - b);
  const deduplicated = coordinates.filter((s, index) => index === 0 || s - coordinates[index - 1] > Number.EPSILON * Math.max(1, Math.abs(s)));
  return constrainHairSamples(deduplicated.map((s) => ({ s, point: pointAt(full, s) })), head);
}

function prefixDisplacement(before: HairCollisionSample[], after: HairCollisionSample[], end: number): number {
  // The difference of two linear segments has a convex norm, so its maximum
  // is at an endpoint. Include both paths' knots and the exact curl boundary.
  const coordinates = [...new Set([0, end, ...before.map((sample) => sample.s).filter((s) => s < end),
    ...after.map((sample) => sample.s).filter((s) => s < end)])].sort((a, b) => a - b);
  const pointAtS = (path: HairCollisionSample[], s: number): number[] => {
    const index = path.findIndex((sample) => sample.s >= s);
    if (index < 0) throw new Error('No reference for prefix point');
    const a = path[Math.max(0, index - 1)], b = path[index];
    const t = a.s === b.s ? 0 : (s - a.s) / (b.s - a.s);
    return a.point.map((value, axis) => value + (b.point[axis] - value) * t);
  };
  let max = 0;
  for (const s of coordinates) {
    const a = pointAtS(before, s), b = pointAtS(after, s);
    max = Math.max(max, Math.hypot(...a.map((value, axis) => value - b[axis])));
  }
  return max * 1000;
}

function triangles(geometry: RibbonGeometryData): Triangle[] {
  const vertex = (index: number) => new Vector3().fromArray(geometry.positions, index * 3);
  const out: Triangle[] = [];
  for (let i = 0; i < geometry.indices.length; i += 3) out.push(new Triangle(vertex(geometry.indices[i]), vertex(geometry.indices[i + 1]), vertex(geometry.indices[i + 2])));
  return out;
}

function distance(point: Vector3, triangle: Triangle): number {
  if (triangle.getArea() > 1e-12) return triangle.closestPointToPoint(point, new Vector3()).distanceTo(point);
  return Math.min(...[[triangle.a, triangle.b], [triangle.b, triangle.c], [triangle.c, triangle.a]].map(([a, b]) =>
    a.distanceToSquared(b) < 1e-20 ? a.distanceTo(point) : new Line3(a, b).closestPointToPoint(point, true, new Vector3()).distanceTo(point)));
}

// Vertices, edge midpoints and centroid in both directions; not an exact Hausdorff distance.
function surfaceDistance(source: Triangle[], target: Triangle[]): number {
  let max = 0;
  for (const { a, b, c } of source) {
    const points = [a, b, c, a.clone().add(b).multiplyScalar(0.5), b.clone().add(c).multiplyScalar(0.5),
      c.clone().add(a).multiplyScalar(0.5), a.clone().add(b).add(c).multiplyScalar(1 / 3)];
    for (const point of points) {
      let nearest = Infinity;
      for (const other of target) nearest = Math.min(nearest, distance(point, other));
      max = Math.max(max, nearest);
    }
  }
  return max * 1000;
}

function minimumHeadDistance(surface: Triangle[]): number {
  const normal = (point: Vector3) => new Vector3(point.x / head.radii[0], point.y / head.radii[1], point.z / head.radii[2]);
  return Math.min(...surface.map(({ a, b, c }) => distance(new Vector3(), new Triangle(normal(a), normal(b), normal(c)))));
}

function seeded(seed: number): () => number {
  return () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 0x100000000; };
}

function centrelineSweep(): void {
  const random = seeded(0xa671db);
  const summary = [false, true].map((fine) => ({ fine, cases: 0, overHalfMm: 0, worstMm: 0, worst: '' }));
  for (const id of ['A', 'B', 'C', 'D']) for (let i = 0; i < 1000; i += 1) {
    const editor = new HairEditor(createDemoHairState());
    const before = editor.exportState().strands.find((strand) => strand.id === id)!;
    const startS = random() * 0.1, endS = startS + 0.002 + random() * (0.29 - startS);
    const radius = 0.002 + random() * 0.05, pitch = 0.002 + random() * 0.13, phase = random() * Math.PI * 2;
    const direction: 1 | -1 = random() < 0.5 ? -1 : 1;
    if (!editor.curlRange(id, { startS, endS, radius, pitch, phase, direction }).changed) throw new Error('Fixture curl failed');
    const after = editor.exportState().strands.find((strand) => strand.id === id)!;
    for (const result of summary) {
      const diff = prefixDisplacement(samples(before, result.fine), samples(after, result.fine), startS);
      result.cases += 1;
      if (diff > 0.5) result.overHalfMm += 1;
      if (diff > result.worstMm) {
        result.worstMm = diff;
        result.worst = JSON.stringify({ id, startS, endS, radius, pitch, phase, direction });
      }
    }
  }
  console.log(JSON.stringify({ centreline: summary }));
}

function ribbonSweep(): void {
  const random = seeded(0x372beef);
  let cases = 0, overHalfMm = 0, headPenetrations = 0, emptyPrefixes = 0, worstMm = 0, minimumHead = Infinity, worst = '';
  for (const attach of [false, true]) for (const id of ['A', 'B', 'C', 'D']) for (let i = 0; i < 60; i += 1) {
    const initial = createDemoHairState();
    const adjusted = attach ? { ...initial, strands: initial.strands.map((strand) => {
      const norm = Math.hypot(...strand.root.map((value, axis) => value / head.radii[axis]));
      return { ...strand, root: strand.root.map((value) => value / norm) as [number, number, number] };
    }) } : initial;
    const editor = new HairEditor(adjusted);
    const before = editor.exportState().strands.find((strand) => strand.id === id)!;
    const startS = random() * 0.17, endS = startS + 0.01 + random() * (0.29 - startS);
    const radius = 0.005 + random() * 0.025, pitch = 0.005 + random() * 0.1, phase = random() * Math.PI * 2;
    const direction: 1 | -1 = random() < 0.5 ? -1 : 1;
    if (!editor.curlRange(id, { startS, endS, radius, pitch, phase, direction }).changed) throw new Error('Fixture curl failed');
    const after = editor.exportState().strands.find((strand) => strand.id === id)!;
    const a = samples(before, true), b = samples(after, true);
    const beforePrefix = triangles(buildVisibleRibbon(a, startS, 0.006, head));
    const afterPrefix = triangles(buildVisibleRibbon(b, startS, 0.006, head));
    const afterFull = triangles(buildVisibleRibbon(b, after.length, 0.006, head));
    cases += 1;
    if (!beforePrefix.length || !afterPrefix.length) { emptyPrefixes += 1; continue; }
    const diff = Math.max(surfaceDistance(beforePrefix, afterPrefix), surfaceDistance(afterPrefix, beforePrefix));
    if (diff > 0.5) overHalfMm += 1;
    if (diff > worstMm) { worstMm = diff; worst = JSON.stringify({ attach, id, startS, endS, radius, pitch, phase, direction }); }
    const nearest = Math.min(minimumHeadDistance(beforePrefix), minimumHeadDistance(afterPrefix), minimumHeadDistance(afterFull));
    minimumHead = Math.min(minimumHead, nearest);
    if (nearest < 1 - 1e-6) headPenetrations += 1;
  }
  console.log(JSON.stringify({ ribbon: { cases, emptyPrefixes, overHalfMm, worstMm, headPenetrations, minimumHead, worst } }));
}

function benchmark(): void {
  const strands = createDemoHairState().strands;
  const timings = [false, true].map((fine) => {
    const run = () => { for (let i = 0; i < 20; i += 1) { const strand = strands[i % strands.length]; buildVisibleRibbon(samples(strand, fine), strand.length, 0.006, head); } };
    for (let i = 0; i < 5; i += 1) run();
    const elapsed: number[] = [];
    for (let i = 0; i < 20; i += 1) { const start = performance.now(); run(); elapsed.push(performance.now() - start); }
    elapsed.sort((a, b) => a - b);
    return { fine, medianMs: (elapsed[9] + elapsed[10]) / 2, samplesPerStrand: strands.map((strand) => samples(strand, fine).length) };
  });
  console.log(JSON.stringify({ benchmark: timings }));
}

centrelineSweep();
ribbonSweep();
benchmark();
