// REJECTED EXPERIMENT. This numerical probe is not imported by the game.
import { Vector3 } from 'three';
import { createDemoHairState, HairEditor, type GuideStrand } from '../src/hair-core';
import type { HairCollisionSample } from '../src/head-collision';
import { head, make as makePath, prefix, pair, safeRibbon } from './experimental-transport-metrics';
import { largestChordExcess } from './strand-stretch';

const requested = Number(process.argv[2] ?? '1');
if (requested !== 0.5 && requested !== 1) throw new Error('Use transport fraction 0.5 or 1');
const fraction: 0.5 | 1 = requested;
const make = (strand: GuideStrand, candidate: boolean) => makePath(strand, candidate, fraction);

// Parameters come from a separately recorded Chromium canvas reproduction.
// Here the curl operations and geometry measurements are numerical only.
const editor = new HairEditor(createDemoHairState());
const strand = () => editor.exportState().strands.find((value) => value.id === 'C')!;
const curl = (startS: number, endS: number) => ({ startS, endS, radius: .025, pitch: .08, phase: .3, direction: -1 as const });
if (!editor.curlRange('C', curl(.175, .375)).changed) throw new Error('First curl failed');
const before = strand();
if (!editor.curlRange('C', curl(.22000000380367904, .4)).changed) throw new Error('Second curl failed');
const after = strand();

function stats(path: HairCollisionSample[]) {
  let length = 0, maxSegmentRatio = 0, minNormalizedDistance = Infinity, maxAngle = 0;
  for (let i = 1; i < path.length; i += 1) {
    const p = new Vector3(...path[i - 1].point), q = new Vector3(...path[i].point), delta = q.clone().sub(p);
    length += delta.length();
    maxSegmentRatio = Math.max(maxSegmentRatio, delta.length() / (path[i].s - path[i - 1].s));
    const normalized = p.clone().divide(new Vector3(...head.radii));
    const direction = q.clone().divide(new Vector3(...head.radii)).sub(normalized);
    const t = direction.lengthSq() ? Math.max(0, Math.min(1, -normalized.dot(direction) / direction.lengthSq())) : 0;
    minNormalizedDistance = Math.min(minNormalizedDistance, normalized.addScaledVector(direction, t).length());
    if (i > 1) {
      const previous = p.clone().sub(new Vector3(...path[i - 2].point));
      if (previous.length() && delta.length()) maxAngle = Math.max(maxAngle, previous.angleTo(delta) * 180 / Math.PI);
    }
  }
  return { length, maxSegmentRatio, minNormalizedDistance, maxAngle, largestChord: largestChordExcess(path) };
}
for (const candidate of [false, true]) {
  const a = make(before, candidate), b = make(after, candidate);
  console.log(JSON.stringify({ mode: candidate ? `transport-${fraction}` : 'current', before: stats(a), after: stats(b),
    prefixMm: prefix(a, b, .22000000380367904), hiddenSuffixPairMm: pair(a, b, .4, .6),
    ribbon: safeRibbon(b, after.length) }));
}
