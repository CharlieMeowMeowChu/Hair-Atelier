import { describe, expect, it } from 'vitest';
import { createDemoHairState, HairEditor } from './hair-core';
import { visibleHairSamples } from './visible-hair';
import type { HairCollisionSample } from './head-collision';

const head = { center: [0, 0, 0] as const, radii: [0.22, 0.2464, 0.2024] as const, clearance: 0.018 };
function at(samples: readonly HairCollisionSample[], s: number) {
  const i = samples.findIndex((sample) => sample.s >= s);
  if (i <= 0) return samples[0].point;
  const a = samples[i - 1], b = samples[i];
  const t = (s - a.s) / (b.s - a.s);
  return a.point.map((v, n) => v + (b.point[n] - v) * t);
}
describe('visible curl prefix', () => {
  it('retains the same visible centreline after a non-grid cut and growth', () => {
    const editor = new HairEditor(createDemoHairState());
    editor.curlRange('C', { startS: 0.04, endS: 0.4, radius: 0.025, pitch: 0.08, phase: 0.3, direction: 1 });
    const get = () => visibleHairSamples(editor.exportState().strands.find((strand) => strand.id === 'C')!, head);
    const before = get();
    editor.cutAt('C', 0.1973);
    const after = get();
    expect(after.at(-1)?.s).toBeCloseTo(0.1973, 10);
    editor.growBy('C', 0.05);
    const grown = get();
    for (let i = 0; i <= 100; i += 1) {
      const s = 0.1973 * i / 100;
      const expected = at(before, s);
      for (const actual of [at(after, s), at(grown, s)]) {
        expect(Math.hypot(...actual.map((v, n) => v - expected[n]))).toBeLessThan(0.0005);
      }
    }
  });
});

it('preserves the displayed prefix while extending beyond a recorded non-grid tail', () => {
  const editor = new HairEditor(createDemoHairState());
  editor.curlRange('C', { startS: 0.04, endS: 0.4, radius: 0.025, pitch: 0.08, phase: 0.3, direction: 1 });
  editor.growBy('C', 0.213);
  const get = () => visibleHairSamples(editor.exportState().strands.find((strand) => strand.id === 'C')!, head);
  const before = get();
  editor.growBy('C', 0.05);
  const after = get();
  for (let i = 0; i <= 100; i += 1) {
    const s = 0.613 * i / 100;
    expect(Math.hypot(...at(before, s).map((v, n) => v - at(after, s)[n]))).toBeLessThan(0.0005);
  }
});

it('avoids a near-reversal in a D curl and preserves that prefix after cut and regrowth', () => {
  const editor = new HairEditor(createDemoHairState());
  expect(editor.curlRange('D', {
    startS: 0.07482893221569248, endS: 0.12482893221569248,
    radius: 0.025, pitch: 0.08, phase: 0.3, direction: -1,
  }).changed).toBe(true);
  const strand = () => editor.exportState().strands.find((item) => item.id === 'D')!;
  const original = visibleHairSamples(strand(), head);
  let maxAngle = 0;
  for (let i = 1; i < original.length - 1; i += 1) {
    if (original[i].s < 0.095 || original[i].s > 0.125) continue;
    const a = original[i - 1].point, b = original[i].point, c = original[i + 1].point;
    const incoming = b.map((value, axis) => value - a[axis]);
    const outgoing = c.map((value, axis) => value - b[axis]);
    const denominator = Math.hypot(...incoming) * Math.hypot(...outgoing);
    expect(denominator).toBeGreaterThan(1e-14);
    const dot = incoming.reduce((sum, value, axis) => sum + value * outgoing[axis], 0) / denominator;
    maxAngle = Math.max(maxAngle, Math.acos(Math.max(-1, Math.min(1, dot))) * 180 / Math.PI);
  }
  // A 170° reversal was found in a collision-routing prototype. This bound
  // guards the fixture; it is not a general definition of natural-looking hair.
  expect(maxAngle).toBeLessThan(100);
  const cut = 0.1173;
  expect(editor.cutAt('D', cut).changed).toBe(true);
  const cutSamples = visibleHairSamples(strand(), head);
  expect(editor.growBy('D', 0.05).changed).toBe(true);
  const grownSamples = visibleHairSamples(strand(), head);
  for (let i = 0; i <= 100; i += 1) {
    const s = cut * i / 100;
    for (const samples of [cutSamples, grownSamples]) {
      const expected = at(original, s), actual = at(samples, s);
      expect(Math.hypot(...actual.map((value, axis) => value - expected[axis]))).toBeLessThanOrEqual(0.0005);
    }
  }
});
