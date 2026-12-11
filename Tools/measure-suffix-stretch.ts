// Isolated diagnostic: no game code imports this file or changes saved data.
import { createDemoHairState, HairEditor, pointAt, type Vec3 } from '../src/hair-core';
import type { HairCollisionSample } from '../src/head-collision';
import { visibleHairSamples } from '../src/visible-hair';
import { largestChordExcess } from './strand-stretch';

const head = { center: [0, 0, 0] as const, radii: [0.22, 0.2464, 0.2024] as const, clearance: 0.018 };
const first = { startS: 0.0626313972962089, endS: 0.2379668114101514, radius: 0.005386066944338381,
  pitch: 0.08174311732873321, phase: 4.418418175869282, direction: -1 as const };
const second = { startS: 0.06720586784556508, endS: 0.1265956902145408, radius: 0.0064791213558055465,
  pitch: 0.05420470895245671, phase: 0.5540611636257, direction: 1 as const };
const editor = new HairEditor(createDemoHairState());
const strand = () => editor.exportState().strands.find((value) => value.id === 'B')!;
if (!editor.curlRange('B', first).changed) throw new Error('First curl failed');
const before = strand();
if (!editor.curlRange('B', second).changed) throw new Error('Second curl failed');
const after = strand();

function at(path: readonly HairCollisionSample[], s: number): Vec3 {
  const index = path.findIndex((sample) => sample.s >= s);
  if (index < 0) throw new Error('Position exceeds visible hair');
  if (index === 0) return path[0].point;
  const a = path[index - 1], b = path[index], t = (s - a.s) / (b.s - a.s);
  return [a.point[0] + (b.point[0] - a.point[0]) * t,
    a.point[1] + (b.point[1] - a.point[1]) * t,
    a.point[2] + (b.point[2] - a.point[2]) * t];
}
const baseline = visibleHairSamples(before, head), recurl = visibleHairSamples(after, head);
const coordinates = Array.from({ length: 21 }, (_, index) => second.endS + (0.3 - second.endS) * index / 20);
const oldPoints = coordinates.map((s) => ({ s, point: at(baseline, s) }));
const newPoints = coordinates.map((s) => ({ s, point: at(recurl, s) }));
const restBefore = coordinates.map((s) => ({ s, point: pointAt(before, s) }));
const restAfter = coordinates.map((s) => ({ s, point: pointAt(after, s) }));
console.log(JSON.stringify({ before: largestChordExcess(oldPoints), after: largestChordExcess(newPoints),
  restBefore: largestChordExcess(restBefore), restAfter: largestChordExcess(restAfter),
  samples: coordinates.length, meaning: 'metres; largest sampled chord minus material length' }));
