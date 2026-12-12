// Desktop numerical diagnostic only. This does not exercise the browser UI,
// ribbon surfaces, real v1-v4 files, or iPhone/iPad Safari.
import { createDemoHairState, HairEditor, type GuideStrand } from '../src/hair-core';
import { freeCurlInterval } from '../src/curl-target';
import type { HairCollisionSample } from '../src/head-collision';
import { fullHairSamples } from '../src/visible-hair';

const head = { center: [0, 0, 0] as const, radii: [0.22, 0.2464, 0.2024] as const, clearance: 0.018 };
const parameters = { radius: 0.025, pitch: 0.08, phase: 0.3 };
const toleranceMm = 0.5;
type Mode = 'straight' | 'existing-curl' | 'near-root-saved-curl';

function at(path: readonly HairCollisionSample[], s: number): readonly number[] {
  const index = path.findIndex((sample) => sample.s >= s);
  if (index < 0) throw new Error('Requested prefix extends beyond sampled path');
  if (index === 0) return path[0].point;
  const a = path[index - 1], b = path[index], t = (s - a.s) / (b.s - a.s);
  return a.point.map((value, axis) => value + (b.point[axis] - value) * t);
}

function maxPrefixDifference(a: readonly HairCollisionSample[], b: readonly HairCollisionSample[], end: number) {
  // Each path is piecewise linear; the norm of their difference is convex
  // between adjacent knots, so the maximum is at a union knot or boundary.
  const coordinates = new Set([0, end, ...a.filter((value) => value.s < end).map((value) => value.s),
    ...b.filter((value) => value.s < end).map((value) => value.s)]);
  let mm = 0, atS = 0;
  for (const s of coordinates) {
    const before = at(a, s), after = at(b, s);
    const delta = Math.hypot(...before.map((value, axis) => value - after[axis])) * 1000;
    if (delta > mm) { mm = delta; atS = s; }
  }
  return { mm, atS };
}

function sweep(mode: Mode) {
  let seed = 0x53a1;
  const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
  let cases = 0, overHalfMm = 0, belowTenMm = 0;
  let worst: { mm: number; atS: number; id: string; startS: number; endS: number; direction: number } | undefined;
  for (const id of ['A', 'B', 'C', 'D']) for (let i = 0; i < 1000; i += 1) {
    const editor = new HairEditor(createDemoHairState());
    const get = (): GuideStrand => editor.exportState().strands.find((value) => value.id === id)!;
    let seededStart = 0;
    if (mode !== 'straight') {
      // The third mode models a valid previously saved curl beginning before
      // 10 mm; it is a synthetic current-schema state, not an imported file.
      seededStart = mode === 'near-root-saved-curl' ? 0.001 + random() * 0.008 : 0.01 + random() * 0.08;
      const endS = Math.min(get().length, seededStart + 0.05 + random() * 0.12);
      if (!editor.curlRange(id, { ...parameters, startS: seededStart, endS, direction: random() < 0.5 ? -1 : 1 }).changed) {
        throw new Error('Could not prepare the saved-curl fixture');
      }
    }
    const before = get();
    const hitS = mode === 'near-root-saved-curl'
      ? seededStart + random() * (0.01 - seededStart)
      : 0.01 + random() * (before.length - 0.025);
    // Auto can start below 10 mm when the hit is inside a previously saved
    // near-root curl. A 5 cm span is a separately available UI setting.
    const span = mode === 'near-root-saved-curl' ? undefined : random() < 0.5 ? undefined : 0.05;
    const interval = freeCurlInterval(hitS, before.length, before.curls, span);
    if (!interval) throw new Error('UI selection produced no interval');
    const direction = random() < 0.5 ? -1 : 1;
    if (!editor.curlRange(id, { ...parameters, ...interval, direction }).changed) throw new Error('Curl was rejected');
    const after = get();
    const result = maxPrefixDifference(fullHairSamples(before, head), fullHairSamples(after, head), interval.startS);
    cases += 1;
    if (interval.startS < 0.01) belowTenMm += 1;
    if (result.mm > toleranceMm) overHalfMm += 1;
    if (!worst || result.mm > worst.mm) worst = { ...result, id, ...interval, direction };
  }
  return { mode, cases, belowTenMm, overHalfMm, worst };
}

for (const mode of ['straight', 'existing-curl', 'near-root-saved-curl'] as const) console.log(JSON.stringify(sweep(mode)));
