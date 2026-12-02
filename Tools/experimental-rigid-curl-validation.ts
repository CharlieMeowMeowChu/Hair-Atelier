// EXPERIMENT ONLY: no app imports this file. These limited numerical probes
// are not a production routing algorithm, a user-facing preview or Gate 2.
import { Line3, Quaternion, Triangle, Vector3 } from 'three';
import { createDemoHairState, HairEditor, pointAt, type GuideStrand, type Vec3 } from '../src/hair-core';
import { constrainHairSamples, type HairCollisionSample } from '../src/head-collision';
import { visibleHairSamples } from '../src/visible-hair';
import { buildVisibleRibbon } from '../src/visible-ribbon';
import type { RibbonGeometryData } from '../src/ribbon-geometry';

const head = { center: [0, 0, 0] as const, radii: [0.22, 0.2464, 0.2024] as const, clearance: 0.018 };
const scale = new Vector3(...head.radii), origin = new Vector3();
const normalized = (point: Vec3) => new Vector3(...point).divide(scale);
const segmentDistance = (a: Vec3, b: Vec3) => new Line3(normalized(a), normalized(b)).closestPointToPoint(origin, true, new Vector3()).length();
const vector = (point: Vector3): Vec3 => [point.x, point.y, point.z];

type Mode = 'full-tail' | 'fixed-virtual';
type Candidate = { angle: number; samples: HairCollisionSample[]; fallbackSegments: number; alignDegrees: number };
function at(samples: readonly HairCollisionSample[], s: number): Vec3 {
  const index = samples.findIndex((sample) => sample.s >= s);
  if (index === 0) return samples[0].point;
  if (index < 0) throw new Error('Requested point is beyond the sampled tail');
  const a = samples[index - 1], b = samples[index], t = (s - a.s) / (b.s - a.s);
  return [0, 1, 2].map((axis) => a.point[axis] + (b.point[axis] - a.point[axis]) * t) as unknown as Vec3;
}

/** Only for investigation: fixed 5° angular sweep, not a recommended solver. */
function candidate(strand: GuideStrand, start: number, mode: Mode): { old: HairCollisionSample[]; chosen?: Candidate } {
  const full = { ...strand, length: strand.maximumLength };
  const old = visibleHairSamples(full, head);
  const displayedStart = new Vector3(...at(old, start));
  const displayedTangent = displayedStart.clone().sub(new Vector3(...at(old, start - 0.005))).normalize();
  const restStart = new Vector3(...pointAt(full, start));
  const restTangent = restStart.clone().sub(new Vector3(...pointAt(full, start - 0.005))).normalize();
  const align = new Quaternion().setFromUnitVectors(restTangent, displayedTangent);
  const prefix = old.filter((sample) => sample.s < start);
  prefix.push({ s: start, point: vector(displayedStart) });
  const restSamples = old.filter((sample) => sample.s > start).map(({ s }) => ({ s, point: pointAt(full, s) }));

  let choiceSamples = restSamples;
  if (mode === 'fixed-virtual') {
    // Test one fixed continuation with the first segment's parameters. Its
    // trial length is 0.20 m regardless of later edits or the visible cut.
    const curl = strand.curls.find((value) => Math.abs(value.startS - start) < 1e-9);
    if (!curl) return { old };
    const end = start + 0.2;
    const virtual = {
      ...strand, length: end, maximumLength: Math.max(strand.maximumLength, end),
      curls: [...strand.curls.filter((value) => value.startS < start - 1e-9), { ...curl, endS: end }],
    };
    choiceSamples = Array.from({ length: 40 }, (_, i) => {
      const s = start + (i + 1) * 0.005;
      return { s, point: pointAt(virtual, s) };
    });
  }
  let selection: { angle: number; rotation: Quaternion } | undefined;
  for (let i = 0; i < 72; i += 1) {
    const step = i === 0 ? 0 : (i % 2 ? Math.ceil(i / 2) : -i / 2);
    const angle = step * 2 * Math.PI / 72;
    const rotation = new Quaternion().setFromAxisAngle(displayedTangent, angle).multiply(align);
    let last = displayedStart, unsafe = false;
    for (const sample of choiceSamples) {
      const next = new Vector3(...sample.point).sub(restStart).applyQuaternion(rotation).add(displayedStart);
      if (segmentDistance(vector(last), vector(next)) < 1 - 1e-8) { unsafe = true; break; }
      last = next;
    }
    if (!unsafe) { selection = { angle, rotation }; break; }
  }
  if (!selection) return { old };
  const samples = [...prefix];
  let fallbackSegments = 0;
  for (const sample of restSamples) {
    const next = new Vector3(...sample.point).sub(restStart).applyQuaternion(selection.rotation).add(displayedStart);
    const value = { s: sample.s, point: vector(next) }, prior = samples.at(-1)!;
    if (mode === 'fixed-virtual' && segmentDistance(prior.point, value.point) < 1 - 1e-8) {
      // Deliberately simple fallback for exposing further counterexamples.
      samples.push(...constrainHairSamples([prior, value], head).slice(1));
      fallbackSegments += 1;
    } else samples.push(value);
  }
  return { old, chosen: {
    angle: selection.angle, samples, fallbackSegments,
    alignDegrees: Math.acos(Math.max(-1, Math.min(1, restTangent.dot(displayedTangent)))) * 180 / Math.PI,
  } };
}

function triangles(mesh: RibbonGeometryData): Triangle[] {
  const result: Triangle[] = [];
  for (let i = 0; i < mesh.indices.length; i += 3) {
    const point = (index: number) => new Vector3().fromArray(mesh.positions, mesh.indices[i + index] * 3);
    result.push(new Triangle(point(0), point(1), point(2)));
  }
  return result;
}
function surfaceDifference(source: RibbonGeometryData, target: RibbonGeometryData): number {
  const all = triangles(target), point = new Vector3(), nearest = new Vector3();
  let max = 0;
  for (let i = 0; i < source.positions.length; i += 3) {
    point.fromArray(source.positions, i);
    let distance = Infinity;
    for (const tri of all) distance = Math.min(distance, tri.closestPointToPoint(point, nearest).distanceTo(point));
    max = Math.max(max, distance);
  }
  return max;
}
function minimumTriangleDistance(mesh: RibbonGeometryData): number {
  let min = Infinity;
  for (const triangle of triangles(mesh)) {
    const points = [triangle.a, triangle.b, triangle.c].map((point) => point.clone().divide(scale));
    const scaled = new Triangle(points[0], points[1], points[2]);
    const distance = scaled.getArea() > 1e-14 ? scaled.closestPointToPoint(origin, new Vector3()).length()
      : Math.min(...points.map((point, i) => new Line3(point, points[(i + 1) % 3]).closestPointToPoint(origin, true, new Vector3()).length()));
    min = Math.min(min, distance);
  }
  return min;
}
function prefixDifference(before: readonly HairCollisionSample[], after: readonly HairCollisionSample[], end: number): number {
  let max = 0;
  for (let i = 0; i <= 100; i += 1) {
    const s = end * i / 100;
    max = Math.max(max, new Vector3(...at(before, s)).distanceTo(new Vector3(...at(after, s))));
  }
  return max;
}
function maxAngleAndStretch(samples: readonly HairCollisionSample[]): { angle: number; stretch: number } {
  let angle = 0, stretch = 0;
  for (let i = 1; i < samples.length; i += 1) {
    const a = new Vector3(...samples[i].point).sub(new Vector3(...samples[i - 1].point));
    const ds = samples[i].s - samples[i - 1].s;
    if (ds > 1e-10) stretch = Math.max(stretch, a.length() / ds);
    if (i === samples.length - 1) continue;
    const b = new Vector3(...samples[i + 1].point).sub(new Vector3(...samples[i].point));
    const denominator = a.length() * b.length();
    if (denominator > 1e-16) angle = Math.max(angle, Math.acos(Math.max(-1, Math.min(1, a.dot(b) / denominator))) * 180 / Math.PI);
  }
  return { angle, stretch };
}

for (const [id, start, end, direction] of [
  ['C', 0.03, 0.4, 1], ['C', 0.0437, 0.4, 1],
  ['D', 0.07482893221569248, 0.12482893221569248, -1],
  ['D', 0.07136258140206336, 0.3, -1],
  ['A', 0.1023, 0.1523, 1], ['B', 0.0927, 0.3, -1],
] as const) {
  const editor = new HairEditor(createDemoHairState());
  if (!editor.curlRange(id, { startS: start, endS: end, radius: 0.025, pitch: 0.08, phase: 0.3, direction }).changed) throw new Error('Cannot create fixture');
  const strand = () => editor.exportState().strands.find((item) => item.id === id)!;
  const before = candidate(strand(), start, 'full-tail');
  if (!before.chosen) { console.log(JSON.stringify({ fixture: id, start, error: 'no safe sampled angle' })); continue; }
  const originalPrefix = buildVisibleRibbon(before.old, start, 0.006, head);
  const trialPrefix = buildVisibleRibbon(before.chosen.samples, start, 0.006, head);
  const prefixMm = Math.max(surfaceDifference(originalPrefix, trialPrefix), surfaceDifference(trialPrefix, originalPrefix)) * 1000;
  const minTriangle = minimumTriangleDistance(buildVisibleRibbon(before.chosen.samples, strand().length, 0.006, head));
  const tail = before.chosen.samples.filter((item) => item.s >= start), full = { ...strand(), length: strand().maximumLength };
  let maxPair = 0;
  for (let i = 0; i < tail.length; i += 1) for (let j = i + 1; j < tail.length; j += 1) {
    const rest = new Vector3(...pointAt(full, tail[i].s)).distanceTo(new Vector3(...pointAt(full, tail[j].s)));
    const shown = new Vector3(...tail[i].point).distanceTo(new Vector3(...tail[j].point));
    maxPair = Math.max(maxPair, Math.abs(rest - shown));
  }
  const cut = (start + strand().length) / 2;
  if (!editor.cutAt(id, cut).changed) throw new Error('Fixture cut failed');
  const clipped = candidate(strand(), start, 'full-tail');
  if (!editor.growBy(id, 0.05).changed) throw new Error('Fixture growth failed');
  const grown = candidate(strand(), start, 'full-tail');
  const cutGrowPrefixMm = clipped.chosen && grown.chosen ? Math.max(
    prefixDifference(before.chosen.samples, clipped.chosen.samples, cut),
    prefixDifference(before.chosen.samples, grown.chosen.samples, cut),
  ) * 1000 : null;
  console.log(JSON.stringify({ fixture: 'fixed', id, start, end, angleDegrees: before.chosen.angle * 180 / Math.PI,
    alignDegrees: before.chosen.alignDegrees, prefixSurfaceMm: prefixMm, minTriangle,
    maxTailPairMm: maxPair * 1000, cutGrowPrefixMm,
    sameAngle: Boolean(clipped.chosen && grown.chosen && before.chosen.angle === clipped.chosen.angle && clipped.chosen.angle === grown.chosen.angle) }));
}

for (const mode of ['full-tail', 'fixed-virtual'] as const) {
  let seed = 91827, changed = 0, noSafe = 0, maxPrefix = 0, maxFallback = 0, maxAngle = 0, maxStretch = 0, sharp = 0, long = 0, badTriangles = 0, empty = 0;
  let first: unknown, firstSharp: unknown;
  const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
  for (let i = 0; i < 300; i += 1) {
    const editor = new HairEditor(createDemoHairState()), strand = () => editor.exportState().strands.find((item) => item.id === 'C')!;
    editor.curlRange('C', { startS: 0.03, endS: 0.4, radius: 0.025, pitch: 0.08, phase: 0.3, direction: 1 });
    const before = candidate(strand(), 0.03, mode);
    if (!before.chosen) throw new Error('Initial fixture has no safe angle');
    const start = 0.045 + random() * 0.3, end = Math.min(0.4, start + 0.05), direction = random() < 0.5 ? -1 : 1;
    if (!editor.curlRange('C', { startS: start, endS: end, radius: 0.025, pitch: 0.08, phase: 0.3, direction }).changed) throw new Error('Fixture re-curl failed');
    const after = candidate(strand(), 0.03, mode);
    if (!after.chosen) { noSafe += 1; first ??= { start, end, direction, noSafe: true }; continue; }
    maxFallback = Math.max(maxFallback, after.chosen.fallbackSegments);
    const difference = prefixDifference(before.chosen.samples, after.chosen.samples, start);
    if (before.chosen.angle !== after.chosen.angle || difference > 0.0005) {
      changed += 1; first ??= { start, end, direction, beforeAngle: before.chosen.angle, afterAngle: after.chosen.angle, differenceMm: difference * 1000 };
    }
    maxPrefix = Math.max(maxPrefix, difference);
    if (mode === 'fixed-virtual') {
      const shape = maxAngleAndStretch(after.chosen.samples);
      maxAngle = Math.max(maxAngle, shape.angle); maxStretch = Math.max(maxStretch, shape.stretch);
      // These are diagnostic red flags for this experiment, not product gates.
      if (shape.angle > 100) { sharp += 1; firstSharp ??= { start, end, direction, ...shape }; }
      if (shape.stretch > 2) long += 1;
      const mesh = buildVisibleRibbon(after.chosen.samples, strand().length, 0.006, head);
      if (!mesh.indices.length) empty += 1;
      else if (minimumTriangleDistance(mesh) < 1 - 1e-6) badTriangles += 1;
    }
  }
  console.log(JSON.stringify({ fixture: 'recurl', mode, count: 300, changed, noSafe, maxPrefixMm: maxPrefix * 1000,
    diagnosticStatus: changed || noSafe || sharp || long || badTriangles || empty ? 'REJECTED' : 'NOT_VALIDATED',
    ...(mode === 'fixed-virtual' ? { maxFallback, maxAngle, maxStretch, sharp, long, badTriangles, empty, firstSharp } : {}), first }));
}

{
  const editor = new HairEditor(createDemoHairState()), strand = () => editor.exportState().strands.find((item) => item.id === 'C')!;
  editor.curlRange('C', { startS: 0.03, endS: 0.4, radius: 0.025, pitch: 0.08, phase: 0.3, direction: 1 });
  for (const mode of ['full-tail', 'fixed-virtual'] as const) {
    const before = candidate(strand(), 0.03, mode);
    const prior = editor.exportHistory();
    editor.growBy('C', 0.4);
    const grown = candidate(strand(), 0.03, mode);
    console.log(JSON.stringify({ fixture: 'growth-beyond-recording', mode, oldMax: 0.6, newMax: strand().maximumLength,
      beforeAngle: before.chosen?.angle, afterAngle: grown.chosen?.angle, fallback: grown.chosen?.fallbackSegments,
      prefixMm: before.chosen && grown.chosen ? prefixDifference(before.chosen.samples, grown.chosen.samples, 0.4) * 1000 : null }));
    editor.undo();
    if (JSON.stringify(editor.exportState()) !== JSON.stringify(prior.current)) throw new Error('Could not reset growth fixture');
  }
}
console.log('Experimental diagnostics only: no real-device, complete renderer, raycast/picking, every-parameter or product approval is implied.');
