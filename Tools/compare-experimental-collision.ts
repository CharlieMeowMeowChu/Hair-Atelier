// Offline comparison only. The experimental route is not used by the app.
import { Line3, Triangle, Vector3 } from 'three';
import { createDemoHairState, HairEditor, pointAt, type GuideStrand, type Vec3 } from '../src/hair-core';
import { constrainHairSamples, type HairCollisionSample } from '../src/head-collision';
import { buildVisibleRibbon } from '../src/visible-ribbon';
import { experimentalConstrainHairSamples as tangentRoute } from './experimental-tangent-routing';
import { experimentalConstrainHairSamples as reflectionRoute } from './experimental-reflection-routing';

declare const process: { argv: readonly string[] };
const useReflection = process.argv.includes('--reflection');
const experimentalConstrainHairSamples = useReflection ? reflectionRoute : tangentRoute;
console.log(JSON.stringify({ route: useReflection ? 'reflection' : 'tangent', experimental: true }));

const head = { center: [0, 0, 0] as const, radii: [0.22, 0.2464, 0.2024] as const, clearance: 0.018 };
const delta = (a: Vec3, b: Vec3) => a.map((v, i) => v - b[i]);
const length = (samples: readonly HairCollisionSample[]) => samples.slice(1).reduce((sum, item, i) => sum + Math.hypot(...delta(item.point, samples[i].point)), 0);
const sampleRaw = (strand: GuideStrand): HairCollisionSample[] => {
  const points = Array.from({ length: Math.floor(strand.length / 0.005) + 1 }, (_, i) => {
    const s = i * 0.005;
    return { s, point: pointAt(strand, s) };
  });
  if (points.at(-1)!.s < strand.length - 1e-10) points.push({ s: strand.length, point: pointAt(strand, strand.length) });
  return points;
};
const angle = (samples: readonly HairCollisionSample[], min: number, max: number) => {
  let highest = 0;
  for (let i = 1; i < samples.length - 1; i += 1) {
    if (samples[i].s < min || samples[i].s > max) continue;
    const a = delta(samples[i].point, samples[i - 1].point), b = delta(samples[i + 1].point, samples[i].point);
    const denominator = Math.hypot(...a) * Math.hypot(...b);
    if (denominator < 1e-14) continue;
    const dot = a.reduce((sum, v, axis) => sum + v * b[axis], 0) / denominator;
    highest = Math.max(highest, Math.acos(Math.max(-1, Math.min(1, dot))) * 180 / Math.PI);
  }
  return highest;
};
const make = (id: string) => new HairEditor(createDemoHairState()).exportState().strands.find((strand) => strand.id === id)!;
for (const curled of [false, true]) {
  const editor = new HairEditor(createDemoHairState());
  if (curled) editor.curlRange('C', { startS: 0.03, endS: 0.4, radius: 0.025, pitch: 0.08, phase: 0.3, direction: 1 });
  const raw = sampleRaw(editor.exportState().strands.find((strand) => strand.id === 'C')!);
  const baseline = constrainHairSamples(raw, head), trial = experimentalConstrainHairSamples(raw, head);
  console.log(JSON.stringify({ fixture: curled ? 'curl' : 'straight', restMm: length(raw) * 1000, baselineMm: length(baseline) * 1000, experimentalMm: length(trial) * 1000 }));
}
const editor = new HairEditor(createDemoHairState());
editor.curlRange('D', { startS: 0.07482893221569248, endS: 0.12482893221569248, radius: 0.025, pitch: 0.08, phase: 0.3, direction: -1 });
const kinkRaw = sampleRaw(editor.exportState().strands.find((strand) => strand.id === 'D')!);
console.log(JSON.stringify({ fixture: 'D-kink', baselineDegrees: angle(constrainHairSamples(kinkRaw, head), 0.095, 0.125), experimentalDegrees: angle(experimentalConstrainHairSamples(kinkRaw, head), 0.095, 0.125) }));

// Smallest 3D principal-axis RMS: a shape indicator, not a curl radius.
const smallestAxisRms = (points: readonly Vec3[]): number => {
  const mean = [0, 1, 2].map((axis) => points.reduce((sum, p) => sum + p[axis], 0) / points.length);
  const matrix = [0, 1, 2].map((row) => [0, 1, 2].map((col) => points.reduce((sum, p) => sum + (p[row] - mean[row]) * (p[col] - mean[col]), 0) / points.length));
  for (let iteration = 0; iteration < 32; iteration += 1) {
    let p = 0, q = 1;
    for (const [i, j] of [[0, 1], [0, 2], [1, 2]]) if (Math.abs(matrix[i][j]) > Math.abs(matrix[p][q])) { p = i; q = j; }
    const off = matrix[p][q];
    if (Math.abs(off) < 1e-16) break;
    const tau = (matrix[q][q] - matrix[p][p]) / (2 * off);
    const t = (tau >= 0 ? 1 : -1) / (Math.abs(tau) + Math.sqrt(1 + tau * tau));
    const c = 1 / Math.sqrt(1 + t * t), s = t * c;
    matrix[p][p] -= t * off; matrix[q][q] += t * off; matrix[p][q] = matrix[q][p] = 0;
    for (let k = 0; k < 3; k += 1) {
      if (k === p || k === q) continue;
      const x = matrix[k][p], y = matrix[k][q];
      matrix[k][p] = matrix[p][k] = c * x - s * y;
      matrix[k][q] = matrix[q][k] = s * x + c * y;
    }
  }
  return Math.sqrt(Math.max(0, Math.min(matrix[0][0], matrix[1][1], matrix[2][2])));
};
const flatEditor = new HairEditor(createDemoHairState());
const flatStart = 0.07136258140206336;
flatEditor.curlRange('D', { startS: flatStart, endS: 0.3, radius: 0.025, pitch: 0.08, phase: 0.3, direction: -1 });
const flatRaw = sampleRaw(flatEditor.exportState().strands.find((strand) => strand.id === 'D')!);
const flatBase = constrainHairSamples(flatRaw, head), flatTrial = experimentalConstrainHairSamples(flatRaw, head);
const firstTurn = (samples: readonly HairCollisionSample[]) => samples.filter(({ s }) => s >= Math.ceil(flatStart / 0.005) * 0.005 - 1e-10 && s <= Math.floor((flatStart + 0.176) / 0.005) * 0.005 + 1e-10 && Math.abs(s / 0.005 - Math.round(s / 0.005)) < 1e-8).map(({ point }) => point);
console.log(JSON.stringify({ fixture: 'D-volume', restAxisRmsMm: smallestAxisRms(firstTurn(flatRaw)) * 1000, baselineAxisRmsMm: smallestAxisRms(firstTurn(flatBase)) * 1000, experimentalAxisRmsMm: smallestAxisRms(firstTurn(flatTrial)) * 1000 }));

let seed = 532193, checked = 0, hidden = 0, crossing = 0;
let volumeCount = 0, worse = 0, sumBase = 0, sumTrial = 0, minTrial = Infinity;
let worstCase: unknown;
let biggestRegression: { difference: number; id: string; startS: number; endS: number; direction: number; baseRatio: number; trialRatio: number } | undefined;
const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
const origin = new Vector3();
for (let i = 0; i < 240; i += 1) {
  const ed = new HairEditor(createDemoHairState()), id = ['A', 'B', 'C', 'D'][i % 4], originalLength = make(id).length;
  const startS = 0.006 + random() * (originalLength - 0.065);
  const endS = Math.min(originalLength, startS + (random() < 0.5 ? 0.05 : originalLength - startS));
  const direction = random() < 0.5 ? -1 : 1;
  if (!ed.curlRange(id, { startS, endS, radius: 0.025, pitch: 0.08, phase: 0.3, direction }).changed) throw new Error('Fixture curl failed');
  for (let stage = 0; stage < 3; stage += 1) {
    if (stage === 1 && !ed.cutAt(id, 0.01 + random() * (originalLength - 0.011)).changed) throw new Error('Fixture cut failed');
    if (stage === 2 && !ed.growBy(id, 0.05).changed) throw new Error('Fixture growth failed');
    const strand = ed.exportState().strands.find((item) => item.id === id)!;
    const raw = sampleRaw(strand);
    const samples = experimentalConstrainHairSamples(raw, head);
    if (stage === 0 && endS - startS >= 0.12) {
      const baseline = constrainHairSamples(raw, head);
      const range = (arr: readonly HairCollisionSample[]) => arr.filter(({ s }) =>
        s >= Math.ceil(startS / 0.005) * 0.005 - 1e-10 &&
        s <= Math.floor(Math.min(endS, startS + 0.176) / 0.005) * 0.005 + 1e-10 &&
        Math.abs(s / 0.005 - Math.round(s / 0.005)) < 1e-8).map(({ point }) => point);
      const rawR = smallestAxisRms(range(raw)), baseR = smallestAxisRms(range(baseline)), trialR = smallestAxisRms(range(samples));
      if (rawR > 1e-8) {
        const baseRatio = baseR / rawR, trialRatio = trialR / rawR;
        volumeCount += 1;
        sumBase += baseRatio; sumTrial += trialRatio;
        if (trialRatio < minTrial) {
          minTrial = trialRatio;
          worstCase = { id, startS, endS, direction, baseRatio, trialRatio };
        }
        const difference = Math.abs(trialR - rawR) - Math.abs(baseR - rawR);
        if (difference > 0) {
          worse += 1;
          if (!biggestRegression || difference > biggestRegression.difference) biggestRegression = { id, startS, endS, direction, difference, baseRatio, trialRatio };
        }
      }
    }
    const geometry = buildVisibleRibbon(samples, strand.length, 0.006, head);
    if (!geometry.indices.length) { hidden += 1; continue; }
    const point = (index: number) => new Vector3(...head.radii.map((r, axis) => geometry.positions[index * 3 + axis] / r) as [number, number, number]);
    for (let j = 0; j < geometry.indices.length; j += 3) {
      const tri = new Triangle(point(geometry.indices[j]), point(geometry.indices[j + 1]), point(geometry.indices[j + 2]));
      const norm = tri.getArea() > 1e-14 ? tri.closestPointToPoint(origin, new Vector3()).length()
        : Math.min(...[[tri.a, tri.b], [tri.b, tri.c], [tri.c, tri.a]].map(([a, b]) => a.distanceToSquared(b) < 1e-22 ? a.length() : new Line3(a, b).closestPointToPoint(origin, true, new Vector3()).length()));
      if (!Number.isFinite(norm) || norm < 1 - 1e-6) crossing += 1;
    }
    checked += 1;
  }
}
console.log(JSON.stringify({ fixture: 'sampled-720', checked, hidden, crossing, warning: 'experimental; not full renderer, all parameters or device validation' }));
if (checked !== 720 || hidden || crossing) throw new Error('Experimental collision sample failed');

console.log(JSON.stringify({ fixture: 'volume-matrix', volumeCount, worse, baseAverage: sumBase / volumeCount, trialAverage: sumTrial / volumeCount, minTrial, worstCase, biggestRegression }));
