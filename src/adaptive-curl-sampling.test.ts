import { expect, it } from 'vitest';
import { createDemoHairState, HairEditor, parseEditorHistory, pointAt } from './hair-core';
import { fullHairSamples, visibleHairSamples } from './visible-hair';
import { canRenderHistory, canRenderSnapshot } from './runtime-budget';
import { applySafeEdit } from './safe-edit';

const head = { center: [0, 0, 0] as const, radii: [0.22, 0.2464, 0.2024] as const, clearance: 0.018 };
const demo = createDemoHairState();
const initial = { ...demo, strands: [{ ...demo.strands[2], root: [0, 0.5, 0] as const, direction: [0, 1, 0] as const }] };

it('samples a tight curl accurately and keeps the same visible prefix through cut and growth', () => {
  const editor = new HairEditor(initial);
  expect(editor.curlRange('C', { startS: 0.04, endS: 0.16, radius: 0.005, pitch: 0.005, phase: 0, direction: 1 }).changed).toBe(true);
  const strand = () => editor.exportState().strands[0];
  const samples = fullHairSamples(strand(), head);
  let maxError = 0;
  for (let i = 1; i < samples.length; i += 1) {
    const a = samples[i - 1], b = samples[i];
    if (a.s < 0.04 - 1e-10 || b.s > 0.16 + 1e-10) continue;
    for (const t of [0.25, 0.5, 0.75]) {
      const s = a.s + t * (b.s - a.s), actual = pointAt(strand(), s);
      const interpolated = a.point.map((value, axis) => value + (b.point[axis] - value) * t);
      maxError = Math.max(maxError, Math.hypot(...actual.map((value, axis) => value - interpolated[axis])));
    }
  }
  expect(maxError).toBeLessThanOrEqual(0.0005);
  const before = visibleHairSamples(strand(), head);
  expect(editor.cutAt('C', 0.1073).changed).toBe(true);
  const after = visibleHairSamples(strand(), head);
  expect(editor.growBy('C', 0.05).changed).toBe(true);
  const grown = visibleHairSamples(strand(), head);
  const at = (values: typeof samples, s: number) => {
    const index = values.findIndex((value) => value.s >= s - 1e-12);
    if (index < 0) throw new Error('Missing sample');
    if (index === 0) return values[0].point;
    const a = values[index - 1], b = values[index], t = Math.max(0, Math.min(1, (s - a.s) / (b.s - a.s)));
    return a.point.map((value, axis) => value + (b.point[axis] - value) * t);
  };
  for (let i = 0; i <= 100; i += 1) {
    const s = 0.1073 * i / 100, expected = at(before, s);
    for (const current of [at(after, s), at(grown, s)]) {
      expect(Math.hypot(...current.map((value, axis) => value - expected[axis]))).toBeLessThanOrEqual(0.0005);
    }
  }
});

it('rejects a curl whose accurate sampling exceeds the render work budget', () => {
  const editor = new HairEditor(initial);
  const before = editor.exportHistory();
  const rejected = applySafeEdit(editor, (candidate) => candidate.curlRange('C', {
    startS: 0.04, endS: 0.16, radius: 1e-10, pitch: 1e-10, phase: 0, direction: 1,
  }), (edit) => edit.changed);
  expect(rejected.accepted).toBe(false);
  expect(editor.exportHistory()).toEqual(before);
  expect(editor.curlRange('C', { startS: 0.04, endS: 0.16, radius: 1e-10, pitch: 1e-10, phase: 0, direction: 1 }).changed).toBe(true);
  expect(canRenderSnapshot(editor.exportState())).toBe(false);
  const saved = editor.exportHistory();
  expect(parseEditorHistory(JSON.stringify(saved))).toEqual(saved);
  expect(canRenderHistory(saved)).toBe(false);
});

it('prevents a single micron-scale curl from allocating a huge ribbon', () => {
  const editor = new HairEditor(initial);
  const before = editor.exportHistory();
  const result = applySafeEdit(editor, (candidate) => candidate.curlRange('C', {
    startS: 0.04, endS: 0.16, radius: 1e-6, pitch: 1e-6, phase: 0, direction: 1,
  }), (edit) => edit.changed);
  expect(result.accepted).toBe(false);
  expect(editor.exportHistory()).toEqual(before);
});

it('still accepts twenty normally tight sample guides', () => {
  const editor = new HairEditor(initial);
  expect(editor.curlRange('C', { startS: 0.04, endS: 0.16, radius: 0.005, pitch: 0.005, phase: 0, direction: 1 }).changed).toBe(true);
  const strand = editor.exportState().strands[0];
  expect(canRenderSnapshot({ ...initial, strands: Array.from({ length: 20 }, (_, i) => ({ ...strand, id: `S${i}` })) })).toBe(true);
});

it('applies the adaptive budget across the whole hairstyle', () => {
  const editor = new HairEditor(initial);
  expect(editor.curlRange('C', { startS: 0.04, endS: 0.16, radius: 0.00004, pitch: 0.00004, phase: 0, direction: 1 }).changed).toBe(true);
  const strand = editor.exportState().strands[0];
  expect(canRenderSnapshot(editor.exportState())).toBe(true);
  expect(canRenderSnapshot({ ...initial, strands: [strand, { ...strand, id: 'D' }] })).toBe(false);
});

it('keeps tight-curl samples stable when growth goes past a non-grid recorded tip', () => {
  const editor = new HairEditor({ ...initial, strands: [{ ...initial.strands[0], length: 0.503, maximumLength: 0.503 }] });
  expect(editor.curlRange('C', { startS: 0.04, endS: 0.503, radius: 0.005, pitch: 0.005, phase: 0, direction: 1 }).changed).toBe(true);
  const samples = () => fullHairSamples(editor.exportState().strands[0], head);
  const before = samples().filter(({ s }) => s <= 0.503);
  expect(editor.growBy('C', 0.05).changed).toBe(true);
  const after = samples().filter(({ s }) => s <= 0.503);
  expect(after).toEqual(before);
  const saved = editor.exportHistory();
  expect(parseEditorHistory(JSON.stringify(saved))).toEqual(saved);
});

it('keeps the untouched prefix when a tighter curl replaces part of a previous curl', () => {
  const editor = new HairEditor(initial);
  expect(editor.curlRange('C', { startS: 0.04, endS: 0.16, radius: 0.005, pitch: 0.005, phase: 0, direction: 1 }).changed).toBe(true);
  const strand = () => editor.exportState().strands[0];
  const before = visibleHairSamples(strand(), head);
  const start = 0.0737;
  expect(editor.curlRange('C', { startS: start, endS: 0.1237, radius: 0.0025, pitch: 0.005, phase: 0.3, direction: -1 }).changed).toBe(true);
  const after = visibleHairSamples(strand(), head);
  const interpolate = (values: typeof before, s: number) => {
    const index = values.findIndex((value) => value.s >= s - 1e-12);
    if (index < 0) throw new Error('Missing sample');
    if (index === 0) return values[0].point;
    const a = values[index - 1], b = values[index], t = Math.max(0, Math.min(1, (s - a.s) / (b.s - a.s)));
    return a.point.map((value, axis) => value + (b.point[axis] - value) * t);
  };
  for (let i = 0; i <= 100; i += 1) {
    const s = start * i / 100, a = interpolate(before, s), b = interpolate(after, s);
    expect(Math.hypot(...a.map((value, axis) => value - b[axis]))).toBeLessThanOrEqual(0.0005);
  }
  const saved = editor.exportHistory();
  editor.undo();
  expect(editor.exportState().strands[0].curls.length).toBe(1);
  editor.redo();
  expect(editor.exportHistory()).toEqual(saved);
  expect(parseEditorHistory(JSON.stringify(saved))).toEqual(saved);
});
