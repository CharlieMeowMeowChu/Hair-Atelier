// Isolated diagnostic only. This smoothing heuristic is NOT used by the application.
// It does not establish ribbon-surface, real-device, or general collision safety.
import { Triangle, Vector3 } from 'three';
import { createDemoHairState, HairEditor, type GuideStrand, type Vec3 } from '../src/hair-core';
import type { HairCollisionSample } from '../src/head-collision';
import { fullHairSamples, visibleHairSamples } from '../src/visible-hair';
import { buildVisibleRibbon } from '../src/visible-ribbon';
import { demoEarMesh, earPenetrationRanges } from './ear-mesh-diagnostic';
import { measureEarRibbon } from './ear-ribbon-diagnostic';

const head = { center: [0, 0, 0] as const, radii: [0.22, 0.2464, 0.2024] as const, clearance: 0.018 };
const ears = [demoEarMesh('left'), demoEarMesh('right')];
declare const process: { readonly argv: readonly string[] };
const horizon = Number(process.argv[2] ?? '0.025');
if (!Number.isFinite(horizon) || horizon <= 0 || horizon > 0.2) throw new Error('Invalid material horizon');

// Compute a conservative sideways push, then spread it over a fixed material
// horizon. A moving maximum followed by an average is intended to preserve
// clearance while reducing sharp turns. This remains an unsafe experiment:
// the grid approximation and finite horizon are not a proof of clearance.
function route(samples: readonly HairCollisionSample[]): HairCollisionSample[] {
  const required = samples.map(({ point }) => {
    const p = [...point] as [number, number, number];
    for (const side of [-1, 1]) {
      if (side * p[0] < 0.16) continue;
      const y = (p[1] - 0.025) / 0.049, z = p[2] / 0.0265;
      const q = y * y + z * z;
      if (q >= 1) continue;
      const outer = 0.218 + 0.0319 * Math.sqrt(1 - q);
      p[0] = side * Math.max(side * p[0], outer);
    }
    return p[0] - point[0];
  });
  const steps = 8;
  const envelopeAt = (position: number, side: number): number => {
    let largest = 0;
    for (let i = 0; i < samples.length; i += 1) {
      if (Math.abs(samples[i].s - position) <= horizon) largest = Math.max(largest, side * required[i]);
    }
    return largest;
  };
  return samples.map(({ s, point }) => {
    let shift = 0;
    for (const side of [-1, 1]) {
      let total = 0;
      for (let step = -steps; step <= steps; step += 1) total += envelopeAt(s + horizon * step / steps, side);
      shift += side * total / (2 * steps + 1);
    }
    return { s, point: [point[0] + shift, point[1], point[2]] as Vec3 };
  });
}

function stats(samples: readonly HairCollisionSample[]) {
  let length = 0, maximumTurn = 0, minimumHead = Infinity;
  const normalized = (p: Vec3) => new Vector3(p[0] / head.radii[0], p[1] / head.radii[1], p[2] / head.radii[2]);
  for (let i = 1; i < samples.length; i += 1) {
    const p = new Vector3(...samples[i - 1].point), q = new Vector3(...samples[i].point);
    length += p.distanceTo(q);
    const a = normalized(samples[i - 1].point), d = normalized(samples[i].point).sub(a);
    const t = d.lengthSq() ? Math.max(0, Math.min(1, -a.dot(d) / d.lengthSq())) : 0;
    minimumHead = Math.min(minimumHead, a.addScaledVector(d, t).length());
    if (i > 1) {
      const prev = p.clone().sub(new Vector3(...samples[i - 2].point));
      const next = q.sub(p);
      if (prev.lengthSq() > 1e-20 && next.lengthSq() > 1e-20) maximumTurn = Math.max(maximumTurn, prev.angleTo(next) * 180 / Math.PI);
    }
  }
  return { lengthMm: length * 1000, maximumTurn, minimumHead, earRanges: ears.map(ear => earPenetrationRanges(samples, ear)) };
}

function measure(strand: GuideStrand) {
  const source = fullHairSamples(strand, head), candidate = route(source);
  const before = visibleHairSamples(strand, head, source), after = visibleHairSamples(strand, head, candidate);
  const beforeRibbon = buildVisibleRibbon(source, strand.length, 0.006, head);
  const afterRibbon = buildVisibleRibbon(candidate, strand.length, 0.006, head);
  let minimumHeadRibbon = Infinity;
  for (let i = 0; i < afterRibbon.indices.length; i += 3) {
    const vertex = (n: number) => new Vector3().fromArray(afterRibbon.positions, afterRibbon.indices[i + n] * 3).divide(new Vector3(...head.radii));
    const closest = new Triangle(vertex(0), vertex(1), vertex(2)).closestPointToPoint(new Vector3(), new Vector3());
    minimumHeadRibbon = Math.min(minimumHeadRibbon, closest.length());
  }
  let maximumDisplacement = 0, maximumPairDelta = 0;
  for (let i = 0; i < before.length; i += 1) {
    const a = new Vector3(...before[i].point), b = new Vector3(...after[i].point);
    maximumDisplacement = Math.max(maximumDisplacement, a.distanceTo(b));
    for (let j = 0; j < i; j += 1) {
      const beforeDistance = a.distanceTo(new Vector3(...before[j].point));
      const afterDistance = b.distanceTo(new Vector3(...after[j].point));
      maximumPairDelta = Math.max(maximumPairDelta, Math.abs(beforeDistance - afterDistance));
    }
  }
  return { before: stats(before), after: stats(after),
    beforeRibbon: ears.map(ear => measureEarRibbon(beforeRibbon, ear)),
    afterRibbon: ears.map(ear => measureEarRibbon(afterRibbon, ear)),
    minimumHeadRibbon, rootShiftMm: new Vector3(...source[0].point).distanceTo(new Vector3(...candidate[0].point)) * 1000,
    maxDisplacementMm: maximumDisplacement * 1000, maxPairDeltaMm: maximumPairDelta * 1000 };
}

function prefixDifference(original: HairCollisionSample[], later: HairCollisionSample[]): number {
  let max = 0;
  for (const sample of later) {
    const index = original.findIndex(value => value.s >= sample.s);
    if (index < 0) throw new Error('No reference point');
    const a = original[Math.max(index - 1, 0)], b = original[index];
    const t = a.s === b.s ? 0 : (sample.s - a.s) / (b.s - a.s);
    const reference = new Vector3(...a.point).lerp(new Vector3(...b.point), t);
    max = Math.max(max, reference.distanceTo(new Vector3(...sample.point)));
  }
  return max * 1000;
}

for (const id of ['A', 'D']) for (const direction of [0, -1, 1]) {
  const editor = new HairEditor(createDemoHairState());
  if (direction !== 0) {
    const result = editor.curlRange(id, { startS: 0.03, endS: 0.28, radius: 0.025, pitch: 0.08, phase: 0.3, direction: direction as -1 | 1 });
    if (!result.changed) throw new Error(`Curl failed: ${result.reason}`);
  }
  const get = () => editor.exportState().strands.find(strand => strand.id === id)!;
  const reference = visibleHairSamples(get(), head, route(fullHairSamples(get(), head)));
  console.log(JSON.stringify({ id, direction, stage: 'original', ...measure(get()) }));
  editor.cutAt(id, 0.1973);
  const cutSamples = visibleHairSamples(get(), head, route(fullHairSamples(get(), head)));
  console.log(JSON.stringify({ id, direction, stage: 'cut', prefixDeltaMm: prefixDifference(reference, cutSamples), ...measure(get()) }));
  editor.growBy(id, 0.05);
  const grownSamples = visibleHairSamples(get(), head, route(fullHairSamples(get(), head)));
  console.log(JSON.stringify({ id, direction, stage: 'grow', prefixDeltaMm: prefixDifference(reference, grownSamples), ...measure(get()) }));
}

// Fixed seed sweep is an exploratory stress probe, not acceptance criteria.
let seed = 0x372beef;
const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 0x100000000; };
const summary = { cases: 0, sourceIntersections: 0, remainingIntersections: 0, headPenetrations: 0,
  sourceRibbonIntersections: 0, remainingRibbonIntersections: 0, centerSafeRibbonUnsafe: 0, headRibbonPenetrations: 0, maximumRootShiftMm: 0,
  prefixShiftCases: 0, maximumPrefixShiftMm: 0, baselineMaximumPrefixShiftMm: 0, worstPrefixCase: '',
  unaffectedChanged: 0, maxPairDeltaMm: 0, maxTurn: 0, maxTurnIncrease: 0, worstCase: '' };
for (const id of ['A', 'D']) for (let i = 0; i < 60; i += 1) {
  const editor = new HairEditor(createDemoHairState());
  const original = editor.exportState().strands.find(value => value.id === id)!;
  const originalSource = fullHairSamples(original, head);
  const originalTrial = visibleHairSamples(original, head, route(originalSource));
  const originalBase = visibleHairSamples(original, head, originalSource);
  const startS = random() * 0.17, endS = startS + 0.01 + random() * (0.29 - startS);
  const radius = 0.005 + random() * 0.025, pitch = 0.005 + random() * 0.1;
  const phase = random() * Math.PI * 2, direction: -1 | 1 = random() < 0.5 ? -1 : 1;
  if (!editor.curlRange(id, { startS, endS, radius, pitch, phase, direction }).changed) continue;
  const strand = editor.exportState().strands.find(value => value.id === id)!;
  const result = measure(strand);
  const updatedSource = fullHairSamples(strand, head);
  const updatedTrial = visibleHairSamples(strand, head, route(updatedSource)).filter(sample => sample.s <= startS);
  const updatedBase = visibleHairSamples(strand, head, updatedSource).filter(sample => sample.s <= startS);
  const prefixShift = prefixDifference(originalTrial, updatedTrial);
  const baseShift = prefixDifference(originalBase, updatedBase);
  if (prefixShift > 0.5) summary.prefixShiftCases += 1;
  summary.baselineMaximumPrefixShiftMm = Math.max(summary.baselineMaximumPrefixShiftMm, baseShift);
  if (prefixShift > summary.maximumPrefixShiftMm) {
    summary.maximumPrefixShiftMm = prefixShift;
    summary.worstPrefixCase = JSON.stringify({ id, startS, endS, radius, pitch, phase, direction, prefixShiftMm: prefixShift, baseShiftMm: baseShift });
  }
  const sourceInside = result.before.earRanges.some(value => value.length > 0);
  summary.cases += 1;
  if (sourceInside) summary.sourceIntersections += 1;
  const remainingCenter = result.after.earRanges.some(value => value.length > 0);
  const remainingRibbon = result.afterRibbon.some(value => value.intersectingTriangles > 0);
  if (remainingCenter) summary.remainingIntersections += 1;
  if (result.beforeRibbon.some(value => value.intersectingTriangles > 0)) summary.sourceRibbonIntersections += 1;
  if (remainingRibbon) summary.remainingRibbonIntersections += 1;
  if (!remainingCenter && remainingRibbon) summary.centerSafeRibbonUnsafe += 1;
  if (result.after.minimumHead < 1 - 1e-8) summary.headPenetrations += 1;
  if (result.minimumHeadRibbon < 1 - 1e-6) summary.headRibbonPenetrations += 1;
  summary.maximumRootShiftMm = Math.max(summary.maximumRootShiftMm, result.rootShiftMm);
  if (!sourceInside && result.maxDisplacementMm > 1e-6) summary.unaffectedChanged += 1;
  summary.maxPairDeltaMm = Math.max(summary.maxPairDeltaMm, result.maxPairDeltaMm);
  const increase = result.after.maximumTurn - result.before.maximumTurn;
  if (increase > summary.maxTurnIncrease) {
    summary.maxTurnIncrease = increase;
    summary.worstCase = JSON.stringify({ id, startS, endS, radius, pitch, phase, direction, before: result.before.maximumTurn, after: result.after.maximumTurn });
  }
  summary.maxTurn = Math.max(summary.maxTurn, result.after.maximumTurn);
}
console.log(JSON.stringify({ sweep: summary }));
