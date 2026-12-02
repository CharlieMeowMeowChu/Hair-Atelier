import { describe, expect, it } from 'vitest';
import { createDemoHairState, HairEditor, parseEditorHistory, type CurlSegment, type GuideStrand, type Vec3 } from './hair-core';
import { restPointAt, restTangentAt } from './arc-length';

const makeCurl = (startS: number, endS: number, direction: -1 | 1): CurlSegment => ({
  startS, endS, direction, radius: 0.025, pitch: 0.08, phase: 0.3,
});

function selected(editor: HairEditor): GuideStrand {
  const strand = editor.exportState().strands.find((item) => item.id === 'C');
  if (!strand) throw new Error('Missing test strand C');
  return strand;
}

function distance(a: Vec3, b: Vec3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}
function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}
function signedVolume(a: Vec3, b: Vec3, c: Vec3, d: Vec3): number {
  const u = b.map((v, i) => v - a[i]), v = c.map((v, i) => v - a[i]), w = d.map((v, i) => v - a[i]);
  return (u[1] * v[2] - u[2] * v[1]) * w[0] + (u[2] * v[0] - u[0] * v[2]) * w[1] + (u[0] * v[1] - u[1] * v[0]) * w[2];
}

/** A rigidly moved suffix may rotate and translate but must not bend or reflect. */
function expectRigidSuffix(before: GuideStrand, after: GuideStrand, start: number, end: number, context: string): void {
  const sampleS = Array.from({ length: 121 }, (_, i) => start + (end - start) * i / 120);
  // Include every original and newly cut curl boundary, not just a regular grid.
  sampleS.push(...before.curls.flatMap((curl) => [curl.startS, curl.endS]).filter((s) => s >= start && s <= end));
  const oldPoints = sampleS.map((s) => restPointAt(before, s));
  const newPoints = sampleS.map((s) => restPointAt(after, s));
  const oldTangents = sampleS.map((s) => restTangentAt(before, s));
  const newTangents = sampleS.map((s) => restTangentAt(after, s));
  let maxDistanceError = 0;
  let maxTangentDotError = 0;
  for (let i = 0; i < sampleS.length; i += 1) {
    for (let j = i + 1; j < sampleS.length; j += 1) {
      maxDistanceError = Math.max(maxDistanceError, Math.abs(distance(oldPoints[i], oldPoints[j]) - distance(newPoints[i], newPoints[j])));
      maxTangentDotError = Math.max(maxTangentDotError, Math.abs(dot(oldTangents[i], oldTangents[j]) - dot(newTangents[i], newTangents[j])));
    }
  }
  expect(maxDistanceError, `${context}: relative pair distances`).toBeLessThanOrEqual(1e-7);
  expect(maxTangentDotError, `${context}: relative tangents`).toBeLessThanOrEqual(1e-6);
  for (const [a, b, c, d] of [[0, 11, 29, 83], [5, 35, 68, 110], [15, 49, 79, 120]]) {
    const oldVolume = signedVolume(oldPoints[a], oldPoints[b], oldPoints[c], oldPoints[d]);
    const newVolume = signedVolume(newPoints[a], newPoints[b], newPoints[c], newPoints[d]);
    expect(Math.abs(oldVolume - newVolume), `${context}: oriented volume`).toBeLessThanOrEqual(1e-10);
  }
}

function originalEditor(): HairEditor {
  const editor = new HairEditor(createDemoHairState());
  expect(editor.curlRange('C', makeCurl(0.09, 0.19, -1)).changed).toBe(true);
  expect(editor.curlRange('C', makeCurl(0.24, 0.34, 1)).changed).toBe(true);
  return editor;
}

describe('untouched suffix after a local curl', () => {
  it.each([
    [0.02, 0.07, -1], // before two existing curls
    [0.20, 0.23, 1],  // in the gap
    [0.11, 0.16, -1], // split an existing curl
    [0.16, 0.28, 1],  // cross the gap into the next curl
  ] as const)('preserves the complete suffix for %f–%f dir %i', (start, end, direction) => {
    const editor = originalEditor();
    const beforeState = editor.exportState();
    const before = selected(editor);
    expect(editor.curlRange('C', makeCurl(start, end, direction)).changed).toBe(true);
    const afterState = editor.exportState();
    const after = selected(editor);
    expect(after.root).toEqual(before.root);
    expect(afterState.strands.filter((s) => s.id !== 'C')).toEqual(beforeState.strands.filter((s) => s.id !== 'C'));
    for (let i = 0; i <= 30; i += 1) expect(distance(restPointAt(before, start * i / 30), restPointAt(after, start * i / 30))).toBeLessThanOrEqual(1e-9);
    expectRigidSuffix(before, after, end, 0.4, `${start}–${end} dir ${direction}`);
    for (const boundary of [start, end, ...after.curls.flatMap((curl) => [curl.startS, curl.endS])]) {
      if (boundary <= 0 || boundary >= after.length) continue;
      expect(dot(restTangentAt(after, boundary - 1e-7), restTangentAt(after, boundary + 1e-7))).toBeGreaterThan(0.999999);
    }
    // Existing, entirely unselected curls keep their physical parameters;
    // an orientation frame may change to transport them as a rigid suffix.
    for (const curl of before.curls.filter((c) => c.startS >= end)) {
      expect(after.curls).toContainEqual(expect.objectContaining({
        startS: curl.startS, endS: curl.endS, radius: curl.radius, pitch: curl.pitch, phase: curl.phase, direction: curl.direction,
      }));
    }
  });

  it('keeps the corrected shape through cut, regrowth and serialized Undo/Redo', () => {
    const editor = originalEditor();
    const before = editor.exportState();
    expect(editor.curlRange('C', makeCurl(0.02, 0.07, -1)).changed).toBe(true);
    const curled = editor.exportState();
    const reference = selected(editor);
    expect(editor.cutAt('C', 0.25).changed).toBe(true);
    const cut = editor.exportState();
    expect(editor.growBy('C', 0.15).changed).toBe(true);
    const grown = editor.exportState();
    const grownStrand = selected(editor);
    for (let i = 0; i <= 100; i += 1) {
      const s = 0.4 * i / 100;
      expect(distance(restPointAt(reference, s), restPointAt(grownStrand, s))).toBeLessThanOrEqual(1e-9);
    }
    const saved = editor.exportHistory();
    const restored = parseEditorHistory(JSON.stringify(saved));
    expect(restored).toEqual(saved);
    const reopened = new HairEditor(restored!.current, restored!);
    for (const state of [cut, curled, before]) { reopened.undo(); expect(reopened.exportState()).toEqual(state); }
    for (const state of [curled, cut, grown]) { reopened.redo(); expect(reopened.exportState()).toEqual(state); }
  });

  it('preserves the entire recorded hidden tail through cut, front curl and regrowth', () => {
    const editor = originalEditor();
    expect(editor.growBy('C', 0.15).changed).toBe(true); // length .55, recorded maximum .6
    expect(editor.curlRange('C', makeCurl(.43, .53, -1)).changed).toBe(true);
    expect(editor.cutAt('C', .29).changed).toBe(true); // the third curl becomes hidden
    const cut = editor.exportState();
    const before = selected(editor);
    expect(before.maximumLength).toBeCloseTo(.6, 12);
    expect(before.curls.some((curl) => curl.startS === .43 && curl.endS === .53)).toBe(true);
    expect(editor.curlRange('C', makeCurl(.02, .07, -1)).changed).toBe(true);
    const recurled = editor.exportState();
    const after = selected(editor);
    expectRigidSuffix(before, after, .07, .6, 'hidden recorded tail');
    expect(after.curls).toContainEqual(expect.objectContaining({ startS: .43, endS: .53, radius: .025, pitch: .08, phase: .3, direction: -1 }));
    expect(editor.growBy('C', .30).changed).toBe(true);
    const grown = editor.exportState();
    const grownStrand = selected(editor);
    expect(grownStrand.length).toBeCloseTo(.59, 12);
    for (let i = 0; i <= 120; i += 1) {
      const s = .59 * i / 120;
      expect(distance(restPointAt(after, s), restPointAt(grownStrand, s))).toBeLessThanOrEqual(1e-9);
    }
    const saved = parseEditorHistory(JSON.stringify(editor.exportHistory()));
    expect(saved).toBeDefined();
    const reopened = new HairEditor(saved!.current, saved!);
    reopened.undo(); expect(reopened.exportState()).toEqual(recurled);
    reopened.undo(); expect(reopened.exportState()).toEqual(cut);
    reopened.redo(); expect(reopened.exportState()).toEqual(recurled);
    reopened.redo(); expect(reopened.exportState()).toEqual(grown);
  });

  it.each([2, 3] as const)('loads legacy v%i history without changing existing shape', (version) => {
    const editor = originalEditor();
    const original = editor.exportState();
    // v2/v3 did not store v4 frame metadata. Remove it from every saved state.
    const downgrade = (state: typeof original) => ({ ...state, schemaVersion: version, strands: state.strands.map((s) => ({
      ...s, curls: s.curls.map(({ frameRoll: _frameRoll, orientationMode: _orientationMode, ...curl }) => curl),
    })) });
    const oldHistory = editor.exportHistory();
    const legacy = { version, current: downgrade(oldHistory.current), undo: oldHistory.undo.map(downgrade), redo: oldHistory.redo.map(downgrade) };
    const loaded = parseEditorHistory(JSON.stringify(legacy));
    expect(loaded).toBeDefined();
    const beforeLegacy = legacy.current.strands.find((s) => s.id === 'C')! as GuideStrand;
    const loadedStrand = loaded!.current.strands.find((s) => s.id === 'C')!;
    for (let i = 0; i <= 100; i += 1) expect(distance(restPointAt(beforeLegacy, i * 0.004), restPointAt(loadedStrand, i * 0.004))).toBeLessThanOrEqual(1e-9);
    const restored = new HairEditor(loaded!.current, loaded!);
    const oldState = restored.exportState();
    expect(restored.curlRange('C', makeCurl(0.02, 0.07, -1)).changed).toBe(true);
    expectRigidSuffix(loadedStrand, selected(restored), 0.07, 0.4, `legacy v${version}`);
    const after = restored.exportState();
    const roundTrip = parseEditorHistory(JSON.stringify(restored.exportHistory()));
    expect(roundTrip).toBeDefined();
    const reopened = new HairEditor(roundTrip!.current, roundTrip!);
    reopened.undo(); expect(reopened.exportState()).toEqual(oldState);
    reopened.redo(); expect(reopened.exportState()).toEqual(after);
  });

  it.each([2, 3, 4] as const)('preserves fixed baseline geometry of v%i current, undo and redo on load', (version) => {
    // Coordinates captured from the pre-fix evaluator at commit 95515dc.
    // Include both historical orientation modes; v4 also has a saved frameRoll.
    const base = createDemoHairState();
    const curls = [
      { startS: .09, endS: .19, radius: .025, pitch: .08, phase: .3, direction: -1 as const },
      { startS: .24, endS: .34, radius: .025, pitch: .08, phase: .9, direction: 1 as const, orientationMode: 'phase-v1' as const,
        ...(version === 4 ? { frameRoll: .71 } : {}) },
    ];
    const state = { ...base, schemaVersion: version, strands: base.strands.map((s) => s.id === 'C' ? { ...s, curls } : s) };
    const legacy = { version, current: state, undo: [state], redo: [state] };
    const input = JSON.stringify(legacy);
    const loaded = parseEditorHistory(input);
    expect(loaded).toBeDefined();
    expect(JSON.stringify(legacy)).toBe(input);
    const points = [0.04, 0.09, 0.12, 0.19, 0.24, 0.29, 0.34, 0.395];
    const fixedPrefix: Vec3[] = [
      [0.05, 0.21, 0.05], [0.05, 0.16, 0.05],
      [0.03701829733803256, 0.13428701947070334, 0.05218336108765964],
      [0.002201044717800435, 0.1485439824175282, 0.09509507994493276],
      [0.020480988273847135, 0.17445255749322802, 0.13375499977328434],
    ];
    const fixedTail: Vec3[] = version === 4 ? [
      [0.004366246096565737, 0.20560432105439944, 0.161987018944131],
      [-0.03593235409487823, 0.18625115620925814, 0.16733884367606836],
      [-0.05414004449791676, 0.13473324566460132, 0.17361458293928148],
    ] : [
      [0.0030811742930475314, 0.20104037149014, 0.16565325701680175],
      [-0.033278117566130694, 0.17558902674722793, 0.17322921511799091],
      [-0.04320857580298133, 0.12164036263242028, 0.17722015979736597],
    ];
    const expected = [...fixedPrefix, ...fixedTail];
    for (const snapshot of [loaded!.current, ...loaded!.undo, ...loaded!.redo]) {
      const strand = snapshot.strands.find((item) => item.id === 'C')!;
      points.forEach((s, i) => expect(distance(restPointAt(strand, s), expected[i]), `v${version} at ${s}`).toBeLessThanOrEqual(1e-10));
    }
  });

  it('keeps the fixed migrated v1 current, undo and redo geometry unchanged', () => {
    // Golden world points captured from the existing v1 migration and evaluator
    // before the change; raw v1 material parameters are not physical arc s.
    const base = createDemoHairState();
    const curls = [
      { startS: .09, endS: .19, radius: .025, pitch: .08, phase: .3, direction: -1 as const },
      { startS: .24, endS: .34, radius: .025, pitch: .08, phase: .9, direction: 1 as const },
    ];
    const state = { ...base, schemaVersion: 1, strands: base.strands.map((s) => s.id === 'C' ? { ...s, curls } : s) };
    const legacy = { version: 1, current: state, undo: [state], redo: [state] };
    const input = JSON.stringify(legacy);
    const loaded = parseEditorHistory(input);
    expect(loaded).toBeDefined();
    expect(JSON.stringify(legacy)).toBe(input);
    const points = [.04, .09, .12, .19, .24, .29, .34, .395];
    const expected: Vec3[] = [
      [.05, .21, .05], [.05, .16, .05],
      [.03701829733803256, .13428701947070334, .05218336108765964],
      [.002201044717800435, .1485439824175282, .09509507994493276],
      [.03981225836172767, .147052054151588, .11980003801319472],
      [.041583388956778856, .10213747665119208, .12239002242446742],
      [-.0014227792234263216, .08623043573897113, .13975342390750678],
      [-.04916625934169596, .09264159453113074, .15779288631019034],
    ];
    for (const snapshot of [loaded!.current, ...loaded!.undo, ...loaded!.redo]) {
      const strand = snapshot.strands.find((item) => item.id === 'C')!;
      expect(strand.length).toBeCloseTo(.6406899299372546, 10);
      expect(strand.maximumLength).toBeCloseTo(.8406899299372439, 10);
      points.forEach((s, i) => expect(distance(restPointAt(strand, s), expected[i]), `v1 at ${s}`).toBeLessThanOrEqual(1e-10));
    }
  });
});
