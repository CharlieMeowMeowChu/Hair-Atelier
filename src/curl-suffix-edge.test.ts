import { describe, expect, it } from 'vitest';
import { restPointAt, restTangentAt } from './arc-length';
import { createDemoHairState, HairEditor, parseEditorHistory, parseHairState, type CurlSegment, type GuideStrand, type HairState, type Vec3 } from './hair-core';

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const distance = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
function signedVolume(a: Vec3, b: Vec3, c: Vec3, d: Vec3): number {
  const u = b.map((v, i) => v - a[i]), v = c.map((value, i) => value - a[i]), w = d.map((value, i) => value - a[i]);
  return (u[1] * v[2] - u[2] * v[1]) * w[0] + (u[2] * v[0] - u[0] * v[2]) * w[1] + (u[0] * v[1] - u[1] * v[0]) * w[2];
}
function strand(state: HairState): GuideStrand {
  const result = state.strands.find((item) => item.id === 'C');
  if (!result) throw new Error('Missing strand C');
  return result;
}
function expectRigid(before: GuideStrand, after: GuideStrand, start: number): void {
  const s = Array.from({ length: 41 }, (_, i) => start + (before.maximumLength - start) * i / 40);
  const oldPoints = s.map((value) => restPointAt(before, value)), newPoints = s.map((value) => restPointAt(after, value));
  const oldTangents = s.map((value) => restTangentAt(before, value)), newTangents = s.map((value) => restTangentAt(after, value));
  for (let i = 0; i < s.length; i += 1) for (let j = i + 1; j < s.length; j += 1) {
    expect(Math.abs(distance(oldPoints[i], oldPoints[j]) - distance(newPoints[i], newPoints[j]))).toBeLessThanOrEqual(1e-7);
    expect(Math.abs(dot(oldTangents[i], oldTangents[j]) - dot(newTangents[i], newTangents[j]))).toBeLessThanOrEqual(1e-6);
  }
  for (const [a, b, c, d] of [[0, 8, 20, 36], [1, 11, 22, 40]]) {
    expect(Math.abs(signedVolume(oldPoints[a], oldPoints[b], oldPoints[c], oldPoints[d]) - signedVolume(newPoints[a], newPoints[b], newPoints[c], newPoints[d]))).toBeLessThanOrEqual(1e-10);
  }
}
const basicCurl = (startS: number, endS: number, direction: -1 | 1): CurlSegment => ({ startS, endS, radius: 0.025, pitch: 0.08, phase: 0.3, direction });

describe('curl suffix numerical edge cases', () => {
  it.each([0.9 - Number.EPSILON, 0.9, 0.9 + Number.EPSILON, -0.9])('preserves the suffix across the world-frame threshold y=%s', (y) => {
    const base = createDemoHairState();
    const oldCurls: CurlSegment[] = [
      { startS: 0.09, endS: 0.19, radius: 0.001, pitch: 0.01, phase: 0, direction: -1, frameRoll: 0 },
      basicCurl(0.24, 0.34, 1),
    ];
    const state: HairState = { ...base, strands: base.strands.map((item) => item.id === 'C'
      // sqrt(.19) is deliberately used at exactly .9: it differs by one ULP
      // from sqrt(1-.9*.9) and exposes a prior world-frame branch reversal.
      ? { ...item, direction: [y === 0.9 ? Math.sqrt(0.19) : Math.sqrt(1 - y * y), y, 0] as Vec3, curls: oldCurls } : item) };
    expect(parseHairState(JSON.stringify(state))).toBeDefined();
    const editor = new HairEditor(state), before = editor.exportState();
    expect(editor.curlRange('C', basicCurl(0.02, 0.07, -1)).changed).toBe(true);
    const after = editor.exportState();
    expect(strand(after).root).toEqual(strand(before).root);
    expect(after.strands.filter((item) => item.id !== 'C')).toEqual(before.strands.filter((item) => item.id !== 'C'));
    for (let i = 0; i <= 10; i += 1) expect(distance(restPointAt(strand(before), i * 0.002), restPointAt(strand(after), i * 0.002))).toBeLessThanOrEqual(1e-9);
    expectRigid(strand(before), strand(after), 0.07);
    const reloaded = parseEditorHistory(JSON.stringify(editor.exportHistory()));
    expect(reloaded).toBeDefined();
    const restored = new HairEditor(reloaded!.current, reloaded!);
    restored.undo(); expect(restored.exportState()).toEqual(before);
    restored.redo(); expect(restored.exportState()).toEqual(after);
  });

  it.each([1e-4, 1e-8, 1e-12, 1e-16, 1e-20])('preserves handedness through an almost opposite tangent at pitch %s', (pitch) => {
    const editor = new HairEditor(createDemoHairState());
    expect(editor.curlRange('C', basicCurl(0.09, 0.19, -1)).changed).toBe(true);
    expect(editor.curlRange('C', basicCurl(0.24, 0.34, 1)).changed).toBe(true);
    const before = strand(editor.exportState());
    expect(editor.curlRange('C', { startS: 0.02, endS: 0.07, radius: 0.05 / Math.PI, pitch, phase: 0, direction: -1 }).changed).toBe(true);
    expectRigid(before, strand(editor.exportState()), 0.07);
  });

  it('uses a proper rotation when the edited tangent is exactly opposite', () => {
    const editor = new HairEditor(createDemoHairState());
    expect(editor.curlRange('C', basicCurl(0.2, 0.3, -1)).changed).toBe(true);
    const before = strand(editor.exportState());
    const endS = 0.01 + Math.PI * 0.025;
    expect(editor.curlRange('C', { startS: 0.01, endS, radius: 0.025, pitch: 1e-300, phase: 0, direction: 1 }).changed).toBe(true);
    const after = strand(editor.exportState());
    expect(dot(restTangentAt(before, endS), restTangentAt(after, endS))).toBeLessThan(-1 + 1e-12);
    expectRigid(before, after, endS);
  });

  it.each(['ordinary-radius', 'tiny-radius'] as const)('refuses to activate a previously covered %s curl within the 1 nm compatibility tolerance', (kind) => {
    const base = createDemoHairState();
    const template = { radius: 0.04, pitch: 0.08, phase: 0.3, direction: -1 as const };
    const ordinary = [
      { ...template, startS: 0.09, endS: 0.2 },
      { ...template, startS: 0.1999999991, endS: 0.1999999992 },
      { ...template, startS: 0.1999999983, endS: 0.1999999984 },
      { ...template, startS: 0.1999999975, endS: 0.35 },
    ];
    const first = { startS: 0.1, endS: 0.2, radius: 0.025, pitch: 0.08, phase: 0, direction: 1 as const };
    const tiny = { startS: 0.1999999991, endS: 0.1999999992, radius: 1e-12, pitch: 1e-12, phase: 0.31, direction: -1 as const };
    const curls = kind === 'ordinary-radius' ? ordinary : [first, tiny,
      { ...tiny, startS: 0.1999999983, endS: 0.1999999984, phase: 0.32 },
      { ...first, startS: 0.1999999975, endS: 0.35, phase: 0.33 }];
    const state: HairState = { ...base, strands: base.strands.map((item) => item.id === 'C' ? { ...item, curls } : item) };
    expect(parseHairState(JSON.stringify(state))).toBeDefined();
    const editor = new HairEditor(state), before = editor.exportHistory();
    const result = editor.curlRange('C', { startS: 0.19999999915, endS: kind === 'ordinary-radius' ? 0.3 : 0.25, radius: 0.015, pitch: 0.05, phase: 0.8, direction: 1 });
    expect(result.changed).toBe(false);
    expect(result.reason).toContain('原髮型已保留');
    expect(editor.exportHistory()).toEqual(before);
  });
});
