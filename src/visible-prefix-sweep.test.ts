import { expect, it } from 'vitest';
import { createDemoHairState, HairEditor } from './hair-core';
import type { HairCollisionSample } from './head-collision';
import { visibleHairSamples } from './visible-hair';

const head = { center: [0, 0, 0] as const, radii: [0.22, 0.2464, 0.2024] as const, clearance: 0.018 };

function interpolate(samples: readonly HairCollisionSample[], s: number): number[] {
  const index = samples.findIndex((sample) => sample.s >= s - 1e-12);
  if (index < 0) throw new Error(`Missing visible sample at ${s}`);
  if (index === 0) return [...samples[0].point];
  const a = samples[index - 1], b = samples[index];
  const t = Math.max(0, Math.min(1, (s - a.s) / (b.s - a.s)));
  return a.point.map((value, axis) => value + (b.point[axis] - value) * t);
}

it('preserves the displayed prefix after cuts and regrowth across varied curls', () => {
  // Fixed seed and demo roots only: this does not establish all parameters,
  // ribbon surface accuracy, actual device performance or Safari acceptance.
  let seed = 293847;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  let maximumError = 0;
  for (let fixture = 0; fixture < 80; fixture += 1) {
    const editor = new HairEditor(createDemoHairState());
    const id = ['A', 'B', 'C', 'D'][fixture % 4];
    const original = editor.exportState().strands.find((strand) => strand.id === id)!;
    const startS = 0.01 + random() * (original.length - 0.13);
    const endS = Math.min(original.length, startS + 0.08 + random() * (original.length - startS - 0.08));
    expect(editor.curlRange(id, {
      startS, endS, radius: 0.01 + random() * 0.03, pitch: 0.04 + random() * 0.08,
      phase: random() * 6.28, direction: random() < 0.5 ? -1 : 1,
    }).changed).toBe(true);
    const samples = () => visibleHairSamples(editor.exportState().strands.find((strand) => strand.id === id)!, head);
    const before = samples();
    const cut = 0.01 + random() * (original.length - 0.02);
    expect(editor.cutAt(id, cut).changed).toBe(true);
    const after = samples();
    expect(editor.growBy(id, 0.05).changed).toBe(true);
    const grown = samples();
    for (let i = 0; i <= 100; i += 1) {
      const s = cut * i / 100;
      const expected = interpolate(before, s);
      for (const actual of [interpolate(after, s), interpolate(grown, s)]) {
        const error = Math.hypot(...actual.map((value, axis) => value - expected[axis]));
        expect(Number.isFinite(error)).toBe(true);
        maximumError = Math.max(maximumError, error);
      }
    }
  }
  expect(maximumError).toBeLessThanOrEqual(0.0005);
});
