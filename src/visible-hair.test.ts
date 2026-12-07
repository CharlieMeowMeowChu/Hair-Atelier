import { describe, expect, it } from 'vitest';
import { createDemoHairState, HairEditor, pointAt, type Vec3 } from './hair-core';
import { visibleHairSamples, visibleTailIsCollapsed } from './visible-hair';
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
  it('distinguishes a collapsed long tail from a short or noncollapsed strand', () => {
    const collapsed = [
      { s: 0, point: [0, 0, 0] as const },
      { s: 0.005, point: [0, 0.004, 0] as const },
      { s: 0.1, point: [0, 0.004, 0] as const },
    ];
    expect(visibleTailIsCollapsed(collapsed, 0.1)).toBe(true);
    expect(visibleTailIsCollapsed(collapsed.slice(0, 2), 0.005)).toBe(false);
    expect(visibleTailIsCollapsed([...collapsed, { s: 0.11, point: [0, 0.0041, 0] }], 0.11)).toBe(false);
    const base = createDemoHairState();
    const short = { ...base.strands[0], root: [0, 0.3, 0] as Vec3, direction: [0, 1, 0] as Vec3, length: 0.005000005 };
    expect(visibleTailIsCollapsed(visibleHairSamples(short, head), short.length)).toBe(false);
  });

  it('keeps a scalp-root prefix stable when a tight curl adds samples near the root', () => {
    const base = createDemoHairState(), source = base.strands[0];
    const normalized = Math.hypot(...source.root.map((value, axis) => value / head.radii[axis]));
    const root: Vec3 = [source.root[0] / normalized, source.root[1] / normalized, source.root[2] / normalized];
    const editor = new HairEditor({ ...base, strands: [{ ...source, root }] });
    const samples = () => visibleHairSamples(editor.exportState().strands[0], head);
    const before = samples(), start = 0.0023;
    expect(editor.curlRange(source.id, { startS: start, endS: start + 0.05, radius: 0.005, pitch: 0.005, phase: 0.3, direction: 1 }).changed).toBe(true);
    const after = samples();
    for (let i = 0; i <= 20; i += 1) {
      const s = start * i / 20, original = at(before, s), current = at(after, s);
      expect(Math.hypot(...current.map((value, axis) => value - original[axis]))).toBeLessThanOrEqual(0.0005);
    }
  });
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

it('keeps a smooth D curl near its tip through cut and regrowth', () => {
  const editor = new HairEditor(createDemoHairState());
  expect(editor.curlRange('D', { startS: 0.15, endS: 0.3, radius: 0.04, pitch: 0.12, phase: 1.24, direction: -1 }).changed).toBe(true);
  const strand = () => editor.exportState().strands.find((item) => item.id === 'D')!;
  const coordinates = [0.29, 0.295, 0.3];
  const raw = coordinates.map((s) => pointAt(strand(), s));
  const shown = () => {
    const samples = visibleHairSamples(strand(), head);
    return coordinates.map((s) => {
      const sample = samples.find((item) => Math.abs(item.s - s) < 1e-10);
      if (!sample) throw new Error(`Missing display sample at ${s}`);
      return sample.point;
    });
  };
  const angle = (points: readonly Vec3[]) => {
    const a = points[1].map((value, axis) => value - points[0][axis]);
    const b = points[2].map((value, axis) => value - points[1][axis]);
    const magnitude = Math.hypot(...a) * Math.hypot(...b);
    if (magnitude < 1e-14) throw new Error('Degenerate hair segment');
    const dot = a.reduce((sum, value, axis) => sum + value * b[axis], 0) / magnitude;
    return Math.acos(Math.max(-1, Math.min(1, dot))) * 180 / Math.PI;
  };
  const before = shown();
  // This fixed-case bound catches a large invented corner, not all kinks.
  expect(Math.abs(angle(before) - angle(raw))).toBeLessThan(20);
  expect(editor.cutAt('D', 0.295).changed).toBe(true);
  expect(editor.growBy('D', 0.005).changed).toBe(true);
  const after = shown();
  for (let i = 0; i < before.length; i += 1) {
    expect(Math.hypot(...after[i].map((value, axis) => value - before[i][axis]))).toBeLessThanOrEqual(0.0005);
  }
});
