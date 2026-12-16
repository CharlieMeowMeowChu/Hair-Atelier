// REJECTED EXPERIMENT: numerical probe only; never imported by the game.
// Run with and without --union after bundling:
// ./node_modules/.bin/esbuild Tools/experimental-local-pose.ts --bundle --platform=node --format=cjs --outfile=/tmp/hair-local-pose.cjs
// node /tmp/hair-local-pose.cjs --union
// 150 iterations, bending weight 0.1, normalized radius 1.025 and --union
// are trial settings, not product tolerances or accepted physical parameters.
import { Vector3 } from 'three';
import { createDemoHairState, HairEditor, pointAt, type GuideStrand } from '../src/hair-core';
import { fullHairSamples, fullHairGridSegments } from '../src/visible-hair';
import { terminalRecordedCurlIndex } from '../src/arc-boundaries';
import { curlContinuationFrame } from '../src/arc-length';
import { baseGridStepMeters, gridCoordinates } from '../src/curl-sampling-grid';
import { head, prefix, pair, safeRibbon } from './experimental-transport-metrics';
import { route } from './experimental-transport-route';
import { largestChordExcess } from './strand-stretch';
import type { HairCollisionSample } from '../src/head-collision';

const vector = (point: readonly number[]) => new Vector3(...point as [number, number, number]);
const tuple = (point: Vector3): [number, number, number] => [point.x, point.y, point.z];

// Rebuild the same complete material horizon used by the current renderer.
// Optionally preserve every old prefix knot in the new sample grid.
function sample(strand: GuideStrand, extra: readonly number[] = []): HairCollisionSample[] {
  const segments = fullHairGridSegments(strand.maximumLength);
  const horizon = segments * baseGridStepMeters;
  const terminal = terminalRecordedCurlIndex(strand);
  let curls = strand.curls;
  if (terminal !== undefined && terminal === curls.length - 1) {
    curls = curls.map((curl, i) => i === terminal ? { ...curl, endS: horizon } : curl);
  } else if (terminal !== undefined) {
    const frame = curlContinuationFrame(strand, strand.maximumLength);
    if (frame) curls = [...curls, { ...curls[terminal], startS: strand.maximumLength, endS: horizon, frameRoll: frame.roll }];
  }
  const full = { ...strand, curls, length: horizon, maximumLength: horizon };
  return [...new Set([...gridCoordinates(full, segments), ...extra])]
    .sort((a, b) => a - b).map((s) => ({ s, point: pointAt(full, s) }));
}

// This intentionally simple fixed-iteration solver is a counterexample probe,
// not a safe production solver: it does not handle ears or prove convergence.
function solve(raw: HairCollisionSample[], iterations: number, bend: number,
  pin?: { samples: HairCollisionSample[]; end: number }): HairCollisionSample[] {
  const initial = route(raw, head, 1);
  const points = initial.map((item) => vector(item.point));
  const source = raw.map((item) => vector(item.point));
  const radii = vector(head.radii), root = points[0].clone();
  const fixed = raw.map((item) => Boolean(pin && item.s <= pin.end + 1e-12));
  function oldAt(s: number): Vector3 {
    const old = pin!.samples, index = old.findIndex((item) => item.s >= s - 1e-13);
    if (index < 0) throw new Error('Pin position beyond old path');
    if (index === 0) return vector(old[0].point);
    const t = (s - old[index - 1].s) / (old[index].s - old[index - 1].s);
    return vector(old[index - 1].point).lerp(vector(old[index].point), t);
  }
  for (let i = 0; i < points.length; i += 1) if (fixed[i]) points[i] = oldAt(raw[i].s);
  const adjacent = source.slice(1).map((point, i) => point.distanceTo(source[i]));
  const bending = source.slice(2).map((point, i) => point.distanceTo(source[i]));
  function constrain(a: number, b: number, length: number, factor: number): void {
    const delta = points[b].clone().sub(points[a]), distance = delta.length();
    if (distance < 1e-15) return;
    const error = (distance - length) * factor / distance;
    const wa = fixed[a] || a === 0 ? 0 : 1, wb = fixed[b] ? 0 : 1, sum = wa + wb;
    if (!sum) return;
    points[b].addScaledVector(delta, -error * wb / sum);
    points[a].addScaledVector(delta, error * wa / sum);
  }
  function pushOutside(i: number): void {
    const normalised = points[i].clone().divide(radii), length = normalised.length();
    if (length < 1.025 && length > 1e-15) points[i].copy(normalised.multiplyScalar(1.025 / length).multiply(radii));
  }
  for (let iteration = 0; iteration < iterations; iteration += 1) {
    for (let i = 0; i < bending.length; i += 1) constrain(i, i + 2, bending[i], bend);
    for (let i = 0; i < adjacent.length; i += 1) constrain(i, i + 1, adjacent[i], 1);
    for (let i = adjacent.length - 1; i >= 0; i -= 1) constrain(i, i + 1, adjacent[i], 1);
    for (let i = 1; i < points.length; i += 1) if (!fixed[i]) pushOutside(i);
    if (!fixed[0]) points[0].copy(root);
  }
  return raw.map((item, i) => ({ s: item.s, point: tuple(points[i]) }));
}

function metrics(path: HairCollisionSample[], raw: HairCollisionSample[], length: number) {
  let maxStretch = 0, minHead = Infinity, maxAngle = 0, total = 0, maxLenErr = 0;
  const radii = vector(head.radii);
  for (let i = 1; i < path.length; i += 1) {
    const a = vector(path[i - 1].point), b = vector(path[i].point), delta = b.clone().sub(a), distance = delta.length();
    const rest = vector(raw[i].point).distanceTo(vector(raw[i - 1].point));
    total += distance;
    maxLenErr = Math.max(maxLenErr, Math.abs(distance - rest));
    maxStretch = Math.max(maxStretch, distance / (path[i].s - path[i - 1].s));
    const q = a.clone().divide(radii), v = b.clone().divide(radii).sub(q);
    const t = v.lengthSq() ? Math.max(0, Math.min(1, -q.dot(v) / v.lengthSq())) : 0;
    minHead = Math.min(minHead, q.addScaledVector(v, t).length());
    if (i > 1) {
      const previous = a.clone().sub(vector(path[i - 2].point));
      if (previous.length() && delta.length()) maxAngle = Math.max(maxAngle, previous.angleTo(delta) * 180 / Math.PI);
    }
  }
  let mesh: ReturnType<typeof safeRibbon> | { error: string };
  try { mesh = safeRibbon(path, length); } catch (error) { mesh = { error: String(error) }; }
  return { total, maxStretch, maxLenErrMm: maxLenErr * 1000, minHead, maxAngle, mesh,
    excessMm: (largestChordExcess(path)?.excess ?? 0) * 1000 };
}

const useUnion = process.argv.includes('--union');
const withPrefix = (strand: GuideStrand, old: HairCollisionSample[], end: number) =>
  sample(strand, useUnion ? [...old.filter((item) => item.s <= end).map((item) => item.s), end] : []);
let seed = 0x6c4d289;
const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
let prefixOver = 0, maxPrefix = 0, suffixWorse = 0, maxRegression = 0, maxSuffix = 0;
let headInside = 0, invalidMesh = 0, maxLenErr = 0, worst: unknown, worstPrefix: unknown;
const started = performance.now();
for (const id of ['A', 'B', 'C', 'D']) for (let i = 0; i < 50; i += 1) {
  const editor = new HairEditor(createDemoHairState());
  const strand = () => editor.exportState().strands.find((item) => item.id === id)!;
  const first = { startS: .04 + random() * .025, endS: .22 + random() * .06, radius: .025, pitch: .08, phase: .3,
    direction: (random() < .5 ? -1 : 1) as -1 | 1 };
  if (!editor.curlRange(id, first).changed) throw new Error('Initial curl failed');
  const before = strand(), start = .001 + random() * .11, end = Math.min(.26, start + .02 + random() * .09);
  const second = { startS: start, endS: end, radius: .025, pitch: .08, phase: .3, direction: (random() < .5 ? -1 : 1) as -1 | 1 };
  if (!editor.curlRange(id, second).changed) throw new Error('Recurl failed');
  const after = strand(), oldA = fullHairSamples(before, head), oldB = fullHairSamples(after, head);
  const a = solve(sample(before), 150, .1), afterRaw = withPrefix(after, a, start);
  const b = solve(afterRaw, 150, .1, { samples: a, end: start });
  const difference = prefix(a, b, start);
  if (difference > .5) prefixOver += 1;
  if (difference > maxPrefix) { maxPrefix = difference; worstPrefix = { id, i, first, second, prefixMm: difference }; }
  const oldSuffix = pair(oldA, oldB, end, .3), newSuffix = pair(a, b, end, .3);
  if (newSuffix - oldSuffix > 1e-6) suffixWorse += 1;
  if (newSuffix - oldSuffix > maxRegression) {
    maxRegression = newSuffix - oldSuffix;
    worst = { id, i, first, second, old: oldSuffix, candidate: newSuffix, prefixMm: difference };
  }
  maxSuffix = Math.max(maxSuffix, newSuffix);
  const m = metrics(b, afterRaw, after.length);
  if (!Number.isFinite(m.minHead) || m.minHead < 1 - 1e-6 ||
      ('min' in m.mesh && (!Number.isFinite(m.mesh.min) || m.mesh.min < 1 - 1e-6))) headInside += 1;
  if ('error' in m.mesh || !m.mesh.triangles) invalidMesh += 1;
  maxLenErr = Math.max(maxLenErr, m.maxLenErrMm);
  random(); // Keep the fixed random sequence aligned with the prior matrix.
}
console.log(JSON.stringify({ status: 'REJECTED_EXPERIMENT', count: 200, mode: useUnion ? 'pin-union' : 'pin', iterations: 150, bend: .1,
  normalizedCollisionRadius: 1.025,
  elapsedMs: performance.now() - started, prefixOver, maxPrefix, suffixWorse, maxRegression, maxSuffix,
  headInside, invalidMesh, maxLenErr, worst, worstPrefix }));

const editor = new HairEditor(createDemoHairState()), strand = () => editor.exportState().strands.find((item) => item.id === 'C')!;
const curl = (startS: number, endS: number) => ({ startS, endS, radius: .025, pitch: .08, phase: .3, direction: -1 as const });
editor.curlRange('C', curl(.175, .375));
const before = strand();
editor.curlRange('C', curl(.22000000380367904, .4));
const after = strand(), oldRaw = sample(before), a = solve(oldRaw, 150, .1);
const newRaw = withPrefix(after, a, .22000000380367904), b = solve(newRaw, 150, .1, { samples: a, end: .22000000380367904 });
const timing: number[] = [];
for (let i = 0; i < 8; i += 1) {
  const start = performance.now();
  solve(newRaw, 150, .1, { samples: a, end: .22000000380367904 });
  if (i >= 3) timing.push(performance.now() - start);
}
timing.sort((x, y) => x - y);
console.log(JSON.stringify({ status: 'REJECTED_EXPERIMENT', case: 'ui', candidate: metrics(b, newRaw, after.length), prefixMm: prefix(a, b, .22000000380367904),
  hiddenSuffixMm: pair(a, b, .4, .6), oldVisiblePrefixChangeMm: prefix(fullHairSamples(before, head), a, .175), solverMedianMs: timing[2], timing }));

const hardEditor = new HairEditor(createDemoHairState());
const hardStrand = () => hardEditor.exportState().strands.find((item) => item.id === 'C')!;
const first = { startS: .03, endS: .4, radius: .025, pitch: .08, phase: .3, direction: 1 as const };
const second = { ...first, startS: .326853334, endS: .376853334 };
hardEditor.curlRange('C', first);
const beforeHard = hardStrand();
hardEditor.curlRange('C', second);
const afterHard = hardStrand(), p = solve(sample(beforeHard), 150, .1), hardRaw = withPrefix(afterHard, p, second.startS);
const q = solve(hardRaw, 150, .1, { samples: p, end: second.startS });
console.log(JSON.stringify({ status: 'REJECTED_EXPERIMENT', case: 'rigid-no-safe-angle', candidate: metrics(q, hardRaw, afterHard.length),
  prefixMm: prefix(p, q, second.startS), suffixPairMm: pair(p, q, second.endS, .4) }));
