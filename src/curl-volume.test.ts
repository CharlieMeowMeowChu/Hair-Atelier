import { expect, it } from 'vitest';
import { createDemoHairState, HairEditor, pointAt, type Vec3 } from './hair-core';
import { visibleHairSamples } from './visible-hair';

const head = { center: [0, 0, 0] as const, radii: [0.22, 0.2464, 0.2024] as const, clearance: 0.018 };

// Smallest PCA axis measures 3D spread; it is not a physical curl radius.
function smallestAxisRms(points: readonly Vec3[]): number {
  const mean = [0, 1, 2].map((axis) => points.reduce((sum, p) => sum + p[axis], 0) / points.length);
  const m = [0, 1, 2].map((row) => [0, 1, 2].map((col) => points.reduce((sum, p) => sum + (p[row] - mean[row]) * (p[col] - mean[col]), 0) / points.length));
  for (let iteration = 0; iteration < 32; iteration += 1) {
    let p = 0, q = 1;
    for (const [i, j] of [[0, 1], [0, 2], [1, 2]]) if (Math.abs(m[i][j]) > Math.abs(m[p][q])) { p = i; q = j; }
    const off = m[p][q];
    if (Math.abs(off) < 1e-16) break;
    const tau = (m[q][q] - m[p][p]) / (2 * off);
    const t = (tau >= 0 ? 1 : -1) / (Math.abs(tau) + Math.sqrt(1 + tau * tau));
    const c = 1 / Math.sqrt(1 + t * t), s = t * c;
    m[p][p] -= t * off; m[q][q] += t * off; m[p][q] = m[q][p] = 0;
    for (let k = 0; k < 3; k += 1) {
      if (k === p || k === q) continue;
      const a = m[k][p], b = m[k][q];
      m[k][p] = m[p][k] = c * a - s * b;
      m[k][q] = m[q][k] = s * a + c * b;
    }
  }
  return Math.sqrt(Math.max(0, Math.min(m[0][0], m[1][1], m[2][2])));
}

it('does not flatten an already-voluminous curl or alter it after cut and regrowth', () => {
  const editor = new HairEditor(createDemoHairState());
  const startS = 0.007152503932826221;
  expect(editor.curlRange('C', { startS, endS: 0.4, radius: 0.025, pitch: 0.08, phase: 0.3, direction: 1 }).changed).toBe(true);
  const strand = () => editor.exportState().strands.find((item) => item.id === 'C')!;
  const coordinates = Array.from({ length: 35 }, (_, index) => (index + 2) * 0.005);
  const pointsAt = (samples: ReturnType<typeof visibleHairSamples>) => coordinates.map((s) => {
    const match = samples.find((sample) => Math.abs(sample.s - s) < 1e-10);
    if (!match) throw new Error(`Missing display sample at ${s}`);
    return match.point;
  });
  const raw = coordinates.map((s) => pointAt(strand(), s));
  const original = pointsAt(visibleHairSamples(strand(), head));
  const restRms = smallestAxisRms(raw), visibleRms = smallestAxisRms(original);
  expect(restRms).toBeGreaterThan(0.001);
  // This bound protects one already-good reference case, not all curl shapes.
  expect(visibleRms / restRms).toBeGreaterThan(0.9);
  expect(editor.cutAt('C', 0.19).changed).toBe(true);
  expect(editor.growBy('C', 0.05).changed).toBe(true);
  const grown = pointsAt(visibleHairSamples(strand(), head));
  for (let i = 0; i < original.length; i += 1) {
    expect(Math.hypot(...grown[i].map((value, axis) => value - original[i][axis]))).toBeLessThanOrEqual(0.0005);
  }
});

it('does not flatten an already-voluminous short D curl', () => {
  const editor = new HairEditor(createDemoHairState());
  const startS = 0.17940753610245883, endS = 0.3;
  expect(editor.curlRange('D', { startS, endS, radius: 0.025, pitch: 0.08, phase: 0.3, direction: -1 }).changed).toBe(true);
  const strand = editor.exportState().strands.find((item) => item.id === 'D')!;
  const samples = visibleHairSamples(strand, head);
  const coordinates = Array.from({ length: Math.floor(endS / 0.005) - Math.ceil(startS / 0.005) + 1 }, (_, index) => (Math.ceil(startS / 0.005) + index) * 0.005);
  const raw = coordinates.map((s) => pointAt(strand, s));
  const shown = coordinates.map((s) => {
    const match = samples.find((sample) => Math.abs(sample.s - s) < 1e-10);
    if (!match) throw new Error(`Missing display sample at ${s}`);
    return match.point;
  });
  const restRms = smallestAxisRms(raw);
  expect(restRms).toBeGreaterThan(0.001);
  // Independent regression fixture; this is not a general volume guarantee.
  expect(smallestAxisRms(shown) / restRms).toBeGreaterThan(0.9);
});
