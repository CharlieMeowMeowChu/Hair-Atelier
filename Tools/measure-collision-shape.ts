import { createDemoHairState, HairEditor, pointAt, type Vec3 } from '../src/hair-core';
import { visibleHairSamples } from '../src/visible-hair';

// Diagnostic only: compare the saved Rest curve and the current rendered
// centreline at matching material coordinates. This does not modify the app.
const head = { center: [0, 0, 0] as const, radii: [0.22, 0.2464, 0.2024] as const, clearance: 0.018 };
const distance = (a: readonly number[], b: readonly number[]) => Math.hypot(...a.map((value, index) => value - b[index]));
const pathLength = (points: readonly Vec3[]) => points.slice(1).reduce((sum, point, index) => sum + distance(point, points[index]), 0);

for (const curled of [false, true]) {
  const editor = new HairEditor(createDemoHairState());
  if (curled && !editor.curlRange('C', { startS: 0.03, endS: 0.4, radius: 0.025, pitch: 0.08, phase: 0.3, direction: 1 }).changed) {
    throw new Error('Could not create the curl fixture');
  }
  const strand = editor.exportState().strands.find((item) => item.id === 'C');
  if (!strand) throw new Error('Missing fixture strand');
  const before = JSON.stringify(editor.exportHistory());
  const samples = visibleHairSamples(strand, head);
  if (samples.length < 2) throw new Error('No visible hair samples');
  const raw = samples.map(({ s }) => pointAt(strand, s));
  const shown = samples.map(({ point }) => point);
  let maxPointShift = 0, maxPairDifference = 0;
  for (let i = 0; i < samples.length; i += 1) {
    maxPointShift = Math.max(maxPointShift, distance(raw[i], shown[i]));
    for (let j = i + 1; j < samples.length; j += 1) {
      maxPairDifference = Math.max(maxPairDifference, Math.abs(distance(raw[i], raw[j]) - distance(shown[i], shown[j])));
    }
  }
  if (before !== JSON.stringify(editor.exportHistory())) throw new Error('Rendering altered stored hair history');
  console.log(JSON.stringify({
    fixture: curled ? 'curl' : 'straight', samples: samples.length,
    materialLengthMm: strand.length * 1000,
    rawPolylineMm: pathLength(raw) * 1000,
    shownPolylineMm: pathLength(shown) * 1000,
    maxPointShiftMm: maxPointShift * 1000,
    maxPairDifferenceMm: maxPairDifference * 1000,
  }));
}
