import { describe, expect, it } from 'vitest';
import { canonicalState, createDemoHairState, HairEditor, parseEditorHistory, parseHairState, pointAt } from './hair-core';

describe('HairEditor core invariants', () => {
  it('does not add history or discard redo when the resulting curl is identical', () => {
    const editor = new HairEditor(createDemoHairState());
    const curl = { startS: .1, endS: .3, radius: .025, pitch: .08, phase: .3, direction: 1 as const };
    expect(editor.curlRange('C', curl).changed).toBe(true);
    const curled = editor.exportState();
    expect(editor.growBy('A', .05).changed).toBe(true);
    const grown = editor.exportState();
    editor.undo();
    expect(editor.exportState()).toEqual(curled);
    const history = editor.exportHistory();
    expect(editor.curlRange('C', curl).changed).toBe(false);
    expect(editor.exportHistory()).toEqual(history);
    editor.redo();
    expect(editor.exportState()).toEqual(grown);
    const parsed = parseEditorHistory(JSON.stringify(editor.exportHistory()));
    expect(parsed).toBeDefined();
    const restored = new HairEditor(parsed!.current, parsed);
    restored.undo();
    expect(restored.exportState()).toEqual(curled);
    const restoredHistory = restored.exportHistory();
    expect(restored.curlRange('C', curl).changed).toBe(false);
    expect(restored.exportHistory()).toEqual(restoredHistory);
    restored.undo();
    expect(restored.exportState()).toEqual(createDemoHairState());
  });

  it('still records changed curl frames and genuinely different parameters', () => {
    const curl = { startS: .1, endS: .3, radius: .025, pitch: .08, phase: .3, direction: 1 as const };
    const initial = createDemoHairState();
    const withFrame = { ...initial, strands: initial.strands.map((strand) => strand.id === 'C'
      ? { ...strand, curls: [{ ...curl, frameRoll: .8, orientationMode: 'phase-v1' as const }] } : strand) };
    const editor = new HairEditor(withFrame);
    expect(editor.curlRange('C', curl).changed).toBe(true);
    expect(editor.exportState().strands.find((strand) => strand.id === 'C')!.curls[0].frameRoll).toBeUndefined();
    editor.undo();
    expect(editor.exportState()).toEqual(withFrame);
    const changedDirection = { ...curl, direction: -1 as const };
    expect(editor.curlRange('C', changedDirection).changed).toBe(true);
    expect(editor.exportState().strands.find((strand) => strand.id === 'C')!.curls[0].direction).toBe(-1);

    const intervalEditor = new HairEditor(initial);
    expect(intervalEditor.curlRange('C', curl).changed).toBe(true);
    expect(intervalEditor.curlRange('C', { ...curl, endS: .32 }).changed).toBe(true);
    expect(intervalEditor.exportState().strands.find((strand) => strand.id === 'C')!.curls[0].endS).toBe(.32);
    intervalEditor.undo();
    expect(intervalEditor.exportState().strands.find((strand) => strand.id === 'C')!.curls[0].endS).toBe(.3);
  });

  it('does not collapse signed zero or discard extra stored curl fields as an identical edit', () => {
    const initial = createDemoHairState();
    const curl = { startS: .1, endS: .3, radius: .025, pitch: .08, phase: -0, direction: 1 as const };
    const editor = new HairEditor(initial);
    expect(editor.curlRange('C', curl).changed).toBe(true);
    expect(editor.curlRange('C', { ...curl, phase: 0 }).changed).toBe(true);
    editor.undo();
    expect(Object.is(editor.exportState().strands.find((strand) => strand.id === 'C')!.curls[0].phase, -0)).toBe(true);
    const extended = { ...initial, strands: initial.strands.map((strand) => strand.id === 'C'
      ? { ...strand, curls: [{ ...curl, orientationMode: 'phase-v1' as const, custom: 3 }] } : strand) };
    const withExtra = new HairEditor(extended);
    expect(withExtra.curlRange('C', curl).changed).toBe(true);
    expect(withExtra.exportState()).not.toEqual(extended);
    withExtra.undo();
    expect(withExtra.exportState()).toEqual(extended);
  });

  it('cuts only the selected strand', () => {
    const editor = new HairEditor(createDemoHairState());
    const before = editor.exportState();
    expect(editor.cutAt('A', 0.15).changed).toBe(true);
    const after = editor.exportState();
    expect(after.strands.find((strand) => strand.id === 'A')?.length).toBe(0.15);
    for (const id of ['B', 'C', 'D']) {
      expect(canonicalState({ schemaVersion: 4, strands: [after.strands.find((strand) => strand.id === id)!] }))
        .toBe(canonicalState({ schemaVersion: 4, strands: [before.strands.find((strand) => strand.id === id)!] }));
    }
  });

  it('preserves the curled prefix after a cut', () => {
    const editor = new HairEditor(createDemoHairState());
    editor.curlRange('C', { startS: 0.04, endS: 0.4, radius: 0.025, pitch: 0.08, phase: 0.3, direction: 1 });
    const curled = editor.exportState().strands.find((strand) => strand.id === 'C')!;
    const sampleS = Array.from({ length: 101 }, (_, index) => index * 0.002);
    const samples = sampleS.map((s) => pointAt(curled, s));
    editor.cutAt('C', 0.2);
    const cut = editor.exportState().strands.find((strand) => strand.id === 'C')!;
    samples.forEach((sample, index) => {
      const result = pointAt(cut, sampleS[index]);
      expect(Math.hypot(sample[0] - result[0], sample[1] - result[1], sample[2] - result[2])).toBeLessThanOrEqual(0.0005);
    });
    expect(cut.curls[0]).toEqual(curled.curls[0]);
  });

  it('grows without scaling or straightening retained curl', () => {
    const editor = new HairEditor(createDemoHairState());
    editor.curlRange('C', { startS: 0.04, endS: 0.4, radius: 0.025, pitch: 0.08, phase: 0, direction: 1 });
    editor.cutAt('C', 0.2);
    const beforeGrow = editor.exportState().strands.find((strand) => strand.id === 'C')!;
    const retained = pointAt(beforeGrow, 0.16);
    editor.growBy('C', 0.1);
    const afterGrow = editor.exportState().strands.find((strand) => strand.id === 'C')!;
    expect(afterGrow.length).toBeCloseTo(0.3);
    expect(pointAt(afterGrow, 0.16)).toEqual(retained);
  });

  it('restores serialized state through undo and redo', () => {
    const editor = new HairEditor(createDemoHairState());
    const initial = canonicalState(editor.exportState());
    editor.curlRange('C', { startS: 0.04, endS: 0.4, radius: 0.025, pitch: 0.08, phase: 0, direction: 1 });
    editor.cutAt('C', 0.2);
    const edited = canonicalState(editor.exportState());
    editor.undo(); editor.undo();
    expect(canonicalState(editor.exportState())).toBe(initial);
    editor.redo(); editor.redo();
    expect(canonicalState(editor.exportState())).toBe(edited);
  });

  it('returns a safe no-op for invalid cuts', () => {
    const editor = new HairEditor(createDemoHairState());
    expect(editor.cutAt('C', Number.NaN).changed).toBe(false);
    expect(editor.cutAt('missing', 0.1).changed).toBe(false);
  });

  it('commits a multi-strand scissors sweep as one undo command', () => {
    const editor = new HairEditor(createDemoHairState());
    const initial = canonicalState(editor.exportState());
    const results = editor.cutManyAt([
      { strandId: 'A', arcLengthMeters: 0.2 },
      { strandId: 'A', arcLengthMeters: 0.12 },
      { strandId: 'B', arcLengthMeters: 0.18 },
      { strandId: 'missing', arcLengthMeters: 0.1 },
    ]);
    expect(results.map((result) => [result.strandId, result.newLength])).toEqual([['A', 0.12], ['B', 0.18]]);
    editor.undo();
    expect(canonicalState(editor.exportState())).toBe(initial);
  });

  it('uses the actual minimum remaining length for multi-strand cuts', () => {
    const editor = new HairEditor(createDemoHairState());
    const results = editor.cutManyAt([
      { strandId: 'A', arcLengthMeters: 0.004 },
      { strandId: 'B', arcLengthMeters: 0.02 },
    ]);
    expect(results.map((result) => [result.strandId, result.newLength])).toEqual([['A', 0.01], ['B', 0.02]]);
    expect(editor.cutManyAt([{ strandId: 'A', arcLengthMeters: 0.001 }])).toEqual([]);
  });

  it('clips only selected strands down to the requested guard length', () => {
    const editor = new HairEditor(createDemoHairState());
    const before = editor.exportState();
    const results = editor.clipManyAt(['A', 'C', 'missing'], 0.06);
    const after = editor.exportState();
    expect(results.map((result) => result.strandId)).toEqual(['A', 'C']);
    expect(after.strands.find((strand) => strand.id === 'A')?.length).toBe(0.06);
    expect(after.strands.find((strand) => strand.id === 'C')?.length).toBe(0.06);
    expect(after.strands.find((strand) => strand.id === 'B')).toEqual(before.strands.find((strand) => strand.id === 'B'));
    expect(editor.clipManyAt(['A', 'C'], 0.06)).toEqual([]);
  });

  it('keeps roots fixed and retained combed geometry stable after cutting', () => {
    const editor = new HairEditor(createDemoHairState());
    const original = editor.exportState().strands.find((strand) => strand.id === 'C')!;
    expect(editor.combBy('C', [0.25, 0, -0.1]).changed).toBe(true);
    const combed = editor.exportState().strands.find((strand) => strand.id === 'C')!;
    const retained = pointAt(combed, 0.16);
    expect(pointAt(combed, 0)).toEqual(original.root);
    editor.cutAt('C', 0.2);
    const cut = editor.exportState().strands.find((strand) => strand.id === 'C')!;
    expect(pointAt(cut, 0.16)).toEqual(retained);
  });

  it('moves a parting without moving roots or erasing a comb direction', () => {
    const editor = new HairEditor(createDemoHairState());
    editor.combBy('C', [0.12, 0, 0]);
    const before = editor.exportState();
    const cDirection = before.strands.find((strand) => strand.id === 'C')!.direction;
    expect(editor.setParting(0).changed).toBe(true);
    const after = editor.exportState();
    expect(after.strands.map((strand) => strand.root)).toEqual(before.strands.map((strand) => strand.root));
    expect(after.strands.find((strand) => strand.id === 'C')!.direction).toEqual(cDirection);
    expect(after.strands.some((strand) => strand.partingOffset?.[0] !== 0)).toBe(true);
  });

  it('stores independent ear-tuck sides without moving roots', () => {
    const editor = new HairEditor(createDemoHairState());
    const before = editor.exportState();
    expect(editor.tuckBehindEar('A', 'left').changed).toBe(true);
    expect(editor.tuckBehindEar('D', 'right').changed).toBe(true);
    const after = editor.exportState();
    expect(after.strands.find((strand) => strand.id === 'A')?.earTuck).toBe('left');
    expect(after.strands.find((strand) => strand.id === 'D')?.earTuck).toBe('right');
    expect(pointAt(after.strands.find((strand) => strand.id === 'A')!, 0)).toEqual(before.strands.find((strand) => strand.id === 'A')!.root);
    editor.undo();
    expect(editor.exportState().strands.find((strand) => strand.id === 'D')?.earTuck).toBeUndefined();
  });

  it('gathers selected strands to a ponytail anchor while retaining downstream curl geometry', () => {
    const editor = new HairEditor(createDemoHairState());
    editor.curlRange('C', { startS: 0.04, endS: 0.4, radius: 0.025, pitch: 0.08, phase: 0, direction: 1 });
    const beforeTie = editor.exportState().strands.find((strand) => strand.id === 'C')!;
    const beforeDelta = pointAt(beforeTie, 0.24).map((value, index) => value - pointAt(beforeTie, 0.2)[index]);
    const results = editor.tieStrands(['A', 'C'], { id: 'pony-low', anchor: [0, 0.02, -0.18], gatherS: 0.16 });
    const afterTie = editor.exportState().strands.find((strand) => strand.id === 'C')!;
    const afterDelta = pointAt(afterTie, 0.24).map((value, index) => value - pointAt(afterTie, 0.2)[index]);
    expect(results.map((result) => result.strandId)).toEqual(['A', 'C']);
    expect(pointAt(afterTie, 0)).toEqual(beforeTie.root);
    pointAt(afterTie, 0.16).forEach((value, index) => expect(value).toBeCloseTo([0, 0.02, -0.18][index]));
    afterDelta.forEach((value, index) => expect(value).toBeCloseTo(beforeDelta[index]));
  });

  it('rejects a competing hair band instead of silently replacing the original tie', () => {
    const editor = new HairEditor(createDemoHairState());
    editor.tieStrands(['A', 'B', 'C', 'D'], { id: 'pony-low', anchor: [0, 0.02, -0.18], gatherS: 0.16 });
    const high = editor.tieStrands(['A', 'B', 'C', 'D'], { id: 'pony-high', anchor: [0, 0.17, -0.16], gatherS: 0.14 });
    expect(high).toHaveLength(0);
    expect(editor.exportState().strands.every((strand) => strand.tie?.id === 'pony-low')).toBe(true);
  });

  it('keeps lower strands free when only the upper group is tied', () => {
    const editor = new HairEditor(createDemoHairState());
    const results = editor.tieStrands(['B', 'C'], { id: 'half-up', anchor: [0, 0.12, -0.15], gatherS: 0.13 });
    const state = editor.exportState();
    expect(results.map((result) => result.strandId)).toEqual(['B', 'C']);
    expect(state.strands.find((strand) => strand.id === 'A')?.tie).toBeUndefined();
    expect(state.strands.find((strand) => strand.id === 'D')?.tie).toBeUndefined();
    expect(state.strands.find((strand) => strand.id === 'B')?.tie?.id).toBe('half-up');
  });

  it('ties two distinguishable groups to the same anchor in one undo step', () => {
    const editor = new HairEditor(createDemoHairState());
    const anchor: [number, number, number] = [0, 0.04, -0.18];
    const results = editor.tieGroups([
      { strandIds: ['A', 'C'], tie: { id: 'pair-left', anchor, gatherS: 0.15 } },
      { strandIds: ['B', 'D'], tie: { id: 'pair-right', anchor, gatherS: 0.15 } },
    ]);
    const tied = editor.exportState();
    expect(results).toHaveLength(4);
    expect(tied.strands.find((strand) => strand.id === 'A')?.tie?.id).toBe('pair-left');
    expect(tied.strands.find((strand) => strand.id === 'C')?.tie?.id).toBe('pair-left');
    expect(tied.strands.find((strand) => strand.id === 'B')?.tie?.id).toBe('pair-right');
    editor.undo();
    expect(editor.exportState().strands.every((strand) => strand.tie === undefined)).toBe(true);
  });

  it('rejects duplicate strand assignments instead of letting the last tie silently win', () => {
    const editor = new HairEditor(createDemoHairState());
    const anchor: [number, number, number] = [0, 0.04, -0.18];
    expect(editor.tieGroups([
      { strandIds: ['A', 'B'], tie: { id: 'left', anchor, gatherS: 0.15 } },
      { strandIds: ['B', 'C'], tie: { id: 'right', anchor, gatherS: 0.15 } },
    ])).toEqual([]);
    expect(editor.exportState().strands.every((strand) => strand.tie === undefined)).toBe(true);
  });

  it('creates three distinct procedural braid paths while keeping roots fixed', () => {
    const editor = new HairEditor(createDemoHairState());
    const before = editor.exportState();
    const results = editor.braidStrands(['B', 'C', 'D'], {
      id: 'braid-demo', axisOrigin: [0.04, 0.22, -0.02], startS: 0.04, endS: 0.24, radius: 0.018, pitch: 0.055,
    });
    const after = editor.exportState();
    const paths = ['B', 'C', 'D'].map((id) => pointAt(after.strands.find((strand) => strand.id === id)!, 0.18));
    expect(results).toHaveLength(3);
    expect(paths[0]).not.toEqual(paths[1]);
    expect(paths[1]).not.toEqual(paths[2]);
    expect(pointAt(after.strands.find((strand) => strand.id === 'B')!, 0)).toEqual(before.strands.find((strand) => strand.id === 'B')!.root);
    const cut = editor.cutAt('C', 0.2);
    expect(cut.changed).toBe(false);
    expect(cut.reason).toContain('拆開辮子');
    expect(editor.exportState().strands.find((strand) => strand.id === 'C')?.braid?.id).toBe('braid-demo');
  });

  it('sweeps all strands to one side while keeping roots and individual comb direction', () => {
    const editor = new HairEditor(createDemoHairState());
    editor.combBy('C', [0.12, 0, 0]);
    const before = editor.exportState();
    const results = editor.sweepToSide('left');
    const after = editor.exportState();
    expect(results).toHaveLength(4);
    expect(after.strands.every((strand) => strand.sideSweepOffset?.[0] === -0.38)).toBe(true);
    expect(after.strands.find((strand) => strand.id === 'C')?.direction).toEqual(before.strands.find((strand) => strand.id === 'C')?.direction);
    expect(after.strands.map((strand) => pointAt(strand, 0))).toEqual(before.strands.map((strand) => strand.root));
  });

  it('leaves a tied strand unchanged when side sweeping its free neighbours', () => {
    const editor = new HairEditor(createDemoHairState());
    editor.tieStrands(['A'], { id: 'pony-low', anchor: [0, 0.02, -0.18], gatherS: 0.16 });
    const results = editor.sweepToSide('right');
    const state = editor.exportState();
    expect(results.map((result) => result.strandId)).toEqual(['B', 'C', 'D']);
    expect(state.strands.find((strand) => strand.id === 'A')?.sideSweepOffset).toBeUndefined();
    expect(state.strands.filter((strand) => strand.id !== 'A').every((strand) => strand.sideSweepOffset?.[0] === 0.38)).toBe(true);
  });

  it('cuts a ponytail free tail while keeping its hair band intact', () => {
    const editor = new HairEditor(createDemoHairState());
    editor.tieStrands(['A'], { id: 'pony-low', anchor: [0, 0.02, -0.18], gatherS: 0.16 });
    expect(editor.cutAt('A', 0.22).changed).toBe(true);
    const strand = editor.exportState().strands.find((item) => item.id === 'A')!;
    expect(strand.length).toBe(0.22);
    expect(strand.tie?.id).toBe('pony-low');
  });

  it('never grows while repeatedly cutting and treats the same cut as a no-op', () => {
    const editor = new HairEditor(createDemoHairState());
    let previousLength = 0.3;
    for (let index = 0; index < 10; index += 1) {
      const requested = 0.29 - index * 0.02;
      const result = editor.cutAt('A', requested);
      expect(result.changed).toBe(true);
      expect(result.newLength).toBeLessThan(previousLength);
      previousLength = result.newLength!;
    }
    expect(editor.cutAt('A', previousLength).changed).toBe(false);
  });

  it('keeps the root fixed through curl, cut, growth, undo and redo', () => {
    const editor = new HairEditor(createDemoHairState());
    const root = editor.exportState().strands.find((strand) => strand.id === 'C')!.root;
    editor.curlRange('C', { startS: 0.04, endS: 0.4, radius: 0.025, pitch: 0.08, phase: 0, direction: 1 });
    editor.cutAt('C', 0.2);
    editor.growBy('C', 0.1);
    editor.undo();
    editor.redo();
    expect(editor.exportState().strands.find((strand) => strand.id === 'C')!.root).toEqual(root);
  });

  it('supports twenty consecutive undo operations', () => {
    const editor = new HairEditor(createDemoHairState());
    const initial = canonicalState(editor.exportState());
    for (let index = 0; index < 20; index += 1) editor.cutAt('C', 0.39 - index * 0.01);
    for (let index = 0; index < 20; index += 1) editor.undo();
    expect(canonicalState(editor.exportState())).toBe(initial);
  });

  it('rejects a curl range entirely beyond the current tip without adding undo state', () => {
    const editor = new HairEditor(createDemoHairState());
    editor.cutAt('C', 0.2);
    const before = canonicalState(editor.exportState());
    const result = editor.curlRange('C', { startS: 0.25, endS: 0.35, radius: 0.025, pitch: 0.08, phase: 0, direction: 1 });
    expect(result.changed).toBe(false);
    expect(canonicalState(editor.exportState())).toBe(before);
    editor.undo();
    expect(editor.exportState().strands.find((strand) => strand.id === 'C')?.length).toBe(0.4);
  });

  it('keeps a local curl endpoint continuous into the downstream strand', () => {
    const editor = new HairEditor(createDemoHairState());
    editor.curlRange('C', { startS: 0.04, endS: 0.2, radius: 0.025, pitch: 0.09, phase: 0.2, direction: 1 });
    const strand = editor.exportState().strands.find((item) => item.id === 'C')!;
    const atEnd = pointAt(strand, 0.2);
    const afterEnd = pointAt(strand, 0.2001);
    const beforeEnd = pointAt(strand, 0.1999);
    const incoming: [number, number, number] = [
      atEnd[0] - beforeEnd[0], atEnd[1] - beforeEnd[1], atEnd[2] - beforeEnd[2],
    ];
    const outgoing: [number, number, number] = [
      afterEnd[0] - atEnd[0], afterEnd[1] - atEnd[1], afterEnd[2] - atEnd[2],
    ];
    const incomingLength = Math.hypot(...incoming);
    const outgoingLength = Math.hypot(...outgoing);
    expect(outgoingLength).toBeCloseTo(0.0001, 7);
    expect((incoming[0] * outgoing[0] + incoming[1] * outgoing[1] + incoming[2] * outgoing[2]) / (incomingLength * outgoingLength))
      .toBeGreaterThan(0.999);
  });

  it('stores and applies clockwise and counter-clockwise curl directions', () => {
    const positive = new HairEditor(createDemoHairState());
    const negative = new HairEditor(createDemoHairState());
    positive.curlRange('C', { startS: 0.04, endS: 0.3, radius: 0.025, pitch: 0.08, phase: 0, direction: 1 });
    negative.curlRange('C', { startS: 0.04, endS: 0.3, radius: 0.025, pitch: 0.08, phase: 0, direction: -1 });
    const positiveStrand = positive.exportState().strands.find((item) => item.id === 'C')!;
    const negativeStrand = negative.exportState().strands.find((item) => item.id === 'C')!;
    expect(positiveStrand.curls[0].direction).toBe(1);
    expect(negativeStrand.curls[0].direction).toBe(-1);
    const positivePoint = pointAt(positiveStrand, 0.07);
    const negativePoint = pointAt(negativeStrand, 0.07);
    expect(Math.hypot(
      positivePoint[0] - negativePoint[0],
      positivePoint[1] - negativePoint[1],
      positivePoint[2] - negativePoint[2],
    )).toBeGreaterThan(0.01);
    expect(pointAt(positiveStrand, 0)).toEqual(positiveStrand.root);
    expect(pointAt(negativeStrand, 0)).toEqual(negativeStrand.root);
  });

  it('continues a tip curl when growth extends beyond the recorded tail', () => {
    const base = createDemoHairState();
    const editor = new HairEditor({ ...base, strands: base.strands.map((strand) => strand.id === 'C' ? { ...strand, maximumLength: strand.length } : strand) });
    editor.curlRange('C', { startS: 0.04, endS: 0.4, radius: 0.025, pitch: 0.08, phase: 0, direction: 1 });
    const original = editor.exportState().strands.find((item) => item.id === 'C')!;
    const oldCurlSample = pointAt(original, 0.16);
    editor.cutAt('C', 0.2);
    editor.growBy('C', 0.25);
    const grown = editor.exportState().strands.find((item) => item.id === 'C')!;
    expect(grown.length).toBeCloseTo(0.45);
    expect(grown.curls[0].endS).toBeCloseTo(grown.maximumLength);
    const justAfterFormerTip = pointAt(grown, 0.4001);
    const atFormerTip = pointAt(grown, 0.4);
    expect(Math.hypot(justAfterFormerTip[0] - atFormerTip[0], justAfterFormerTip[2] - atFormerTip[2])).toBeGreaterThan(0);
    expect(oldCurlSample).toEqual(pointAt(grown, 0.16));
  });

  it('round-trips valid saved state and rejects malformed persistence data', () => {
    const editor = new HairEditor(createDemoHairState());
    editor.curlRange('C', { startS: 0.04, endS: 0.3, radius: 0.025, pitch: 0.08, phase: 0, direction: -1 });
    editor.cutAt('C', 0.2);
    const saved = canonicalState(editor.exportState());
    expect(canonicalState(parseHairState(saved)!)).toBe(saved);
    expect(parseHairState('{')).toBeUndefined();
    expect(parseHairState(JSON.stringify({ schemaVersion: 1, strands: [{ id: 'bad' }] }))).toBeUndefined();
  });

  it('reproduces the complete Gate 2 curl-cut-grow history after undo, redo and reload', () => {
    const editor = new HairEditor(createDemoHairState());
    editor.curlRange('C', { startS: 0.04, endS: 0.4, radius: 0.025, pitch: 0.08, phase: 0.3, direction: 1 });
    editor.cutAt('C', 0.2);
    editor.growBy('C', 0.1);
    const beforeUndo = canonicalState(editor.exportState());
    const expected = editor.exportState().strands.find((strand) => strand.id === 'C')!;
    const samples = [0, 0.04, 0.08, 0.16, 0.2, 0.3].map((s) => pointAt(expected, s));

    editor.undo();
    editor.redo();
    const reloaded = parseHairState(canonicalState(editor.exportState()));
    expect(reloaded).toBeDefined();
    expect(canonicalState(reloaded!)).toBe(beforeUndo);

    const restored = reloaded!.strands.find((strand) => strand.id === 'C')!;
    samples.forEach((sample, index) => {
      const actual = pointAt(restored, [0, 0.04, 0.08, 0.16, 0.2, 0.3][index]);
      expect(Math.hypot(sample[0] - actual[0], sample[1] - actual[1], sample[2] - actual[2])).toBeLessThanOrEqual(0.0005);
    });
  });

  it('preserves up to twenty undo and redo states across a history reload', () => {
    const editor = new HairEditor(createDemoHairState());
    editor.curlRange('C', { startS: 0.04, endS: 0.4, radius: 0.025, pitch: 0.08, phase: 0, direction: 1 });
    editor.cutAt('C', 0.2);
    const beforeUndo = canonicalState(editor.exportState());
    editor.undo();
    const history = parseEditorHistory(JSON.stringify(editor.exportHistory()));
    expect(history).toBeDefined();

    const restored = new HairEditor(history!.current, history!);
    expect(restored.canUndo).toBe(true);
    expect(restored.canRedo).toBe(true);
    restored.redo();
    expect(canonicalState(restored.exportState())).toBe(beforeUndo);
    restored.undo();
    expect(restored.exportHistory().undo).toHaveLength(1);
    expect(parseEditorHistory('{"version":1,"current":{},"undo":[],"redo":[]}')).toBeUndefined();
  });
});

describe('multiple local curls', () => {
  const first = { startS: 0.04, endS: 0.12, radius: 0.025, pitch: 0.08, phase: 0.3, direction: 1 as const, orientationMode: 'phase-v1' as const };
  const second = { startS: 0.2, endS: 0.3, radius: 0.02, pitch: 0.09, phase: 0.1, direction: -1 as const, orientationMode: 'phase-v1' as const };
  it('preserves earlier curl geometry and both segments through cut, growth and history', () => {
    const editor = new HairEditor(createDemoHairState());
    expect(editor.curlRange('C', first).changed).toBe(true);
    const previous = editor.exportState().strands.find((strand) => strand.id === 'C')!;
    const before = pointAt(previous, 0.08);
    expect(editor.curlRange('C', second).changed).toBe(true);
    const get = () => editor.exportState().strands.find((strand) => strand.id === 'C')!;
    expect(get().curls).toEqual([first, second]);
    expect(pointAt(get(), 0.08)).toEqual(before);
    editor.cutAt('C', 0.25);
    editor.growBy('C', 0.05);
    expect(get().curls).toEqual([first, second]);
    editor.undo(); editor.undo(); editor.undo();
    expect(get().curls).toEqual([first]);
    editor.redo();
    expect(get().curls).toEqual([first, second]);
    expect(parseHairState(JSON.stringify(editor.exportState()))?.strands.find((strand) => strand.id === 'C')?.curls).toEqual([first, second]);
  });
  it('rejects non-finite curl parameters without altering history', () => {
    const editor = new HairEditor(createDemoHairState());
    editor.curlRange('C', first);
    const before = canonicalState(editor.exportState());
    for (const key of ['startS', 'endS', 'radius', 'pitch', 'phase'] as const) {
      expect(editor.curlRange('C', { ...second, [key]: Number.NaN }).changed).toBe(false);
      expect(editor.curlRange('C', { ...second, [key]: Number.POSITIVE_INFINITY }).changed).toBe(false);
    }
    expect(canonicalState(editor.exportState())).toBe(before);
    editor.undo();
    expect(editor.exportState().strands.find((strand) => strand.id === 'C')!.curls).toEqual([]);
  });
});

describe('undoable reset', () => {
  it('restores the prior hairstyle and its history after reset, including reload', () => {
    const editor = new HairEditor(createDemoHairState());
    editor.cutAt('C', 0.2);
    editor.growBy('C', 0.05);
    const beforeReset = canonicalState(editor.exportState());
    expect(editor.resetTo(createDemoHairState())).toBe(true);
    expect(canonicalState(editor.exportState())).toBe(canonicalState(createDemoHairState()));
    const saved = parseEditorHistory(JSON.stringify(editor.exportHistory()))!;
    const reloaded = new HairEditor(saved.current, saved);
    reloaded.undo();
    expect(canonicalState(reloaded.exportState())).toBe(beforeReset);
    reloaded.undo();
    expect(reloaded.exportState().strands.find((strand) => strand.id === 'C')?.length).toBeCloseTo(0.2);
    reloaded.redo(); reloaded.redo();
    expect(canonicalState(reloaded.exportState())).toBe(canonicalState(createDemoHairState()));
  });
  it('does not add history when the current hairstyle already matches', () => {
    const editor = new HairEditor(createDemoHairState());
    expect(editor.resetTo(createDemoHairState())).toBe(false);
    expect(editor.canUndo).toBe(false);
  });
});

it('re-curls the end of an existing curl while preserving its prefix and history', async () => {
  const { restTangentAt } = await import('./arc-length');
  const editor = new HairEditor(createDemoHairState());
  editor.curlRange('C', { startS: 0.04, endS: 0.4, radius: 0.025, pitch: 0.08, phase: 0.3, direction: 1 });
  const initial = editor.exportState();
  const strand = initial.strands.find((item) => item.id === 'C')!;
  const prefix = Array.from({ length: 21 }, (_, i) => pointAt(strand, i * 0.01));
  expect(editor.curlRange('C', { startS: 0.2, endS: 0.4, radius: 0.015, pitch: 0.05, phase: 0.8, direction: -1 }).changed).toBe(true);
  const changed = editor.exportState();
  const after = changed.strands.find((item) => item.id === 'C')!;
  expect(after.curls).toHaveLength(2);
  expect(after.curls[0].endS).toBe(0.2);
  expect(after.curls[1]).toMatchObject({ startS: 0.2, endS: 0.4, radius: 0.015, pitch: 0.05, phase: 0.8, direction: -1 });
  prefix.forEach((point, i) => expect(pointAt(after, i * 0.01)).toEqual(point));
  const left = restTangentAt(after, 0.2 - 1e-6), right = restTangentAt(after, 0.2 + 1e-6);
  expect(left.reduce((sum, value, i) => sum + value * right[i], 0)).toBeGreaterThan(0.999999);
  expect(changed.strands.filter((item) => item.id !== 'C')).toEqual(initial.strands.filter((item) => item.id !== 'C'));
  const history = parseEditorHistory(JSON.stringify(editor.exportHistory()))!;
  const restored = new HairEditor(history.current, history);
  restored.undo(); expect(restored.exportState()).toEqual(initial);
  restored.redo(); expect(restored.exportState()).toEqual(changed);
});

it('preserves a hidden original curl when re-curling a cut tip, including growth and saved history', async () => {
  const { restPointAt } = await import('./arc-length');
  const editor = new HairEditor(createDemoHairState());
  const originalCurl = { startS: 0.04, endS: 0.4, radius: 0.025, pitch: 0.08, phase: 0.3, direction: 1 as const };
  const newCurl = { startS: 0.1, endS: 0.2, radius: 0.015, pitch: 0.05, phase: 0.8, direction: -1 as const };
  expect(editor.curlRange('C', originalCurl).changed).toBe(true);
  const original = editor.exportState().strands.find((strand) => strand.id === 'C')!;
  expect(editor.cutAt('C', 0.2).changed).toBe(true);
  const cutState = editor.exportState();
  expect(editor.curlRange('C', newCurl).changed).toBe(true);
  const recurlState = editor.exportState();
  const recurlStrand = recurlState.strands.find((strand) => strand.id === 'C')!;
  expect(recurlStrand.curls).toHaveLength(3);
  expect(recurlStrand.curls[1]).toMatchObject(newCurl);
  expect(recurlStrand.curls[2]).toMatchObject({ startS: 0.2, endS: 0.4, radius: 0.025, pitch: 0.08, phase: 0.3, direction: 1 });
  expect(Number.isFinite(recurlStrand.curls[2].frameRoll)).toBe(true);
  expect(editor.growBy('C', 0.2).changed).toBe(true);
  const grownState = editor.exportState();
  const grown = grownState.strands.find((strand) => strand.id === 'C')!;
  const distance = (a: readonly number[], b: readonly number[]) => Math.hypot(...a.map((value, i) => value - b[i]));
  const samples = [0.2, 0.24, 0.3, 0.35, 0.39];
  for (const a of samples) for (const b of samples) {
    expect(distance(restPointAt(original, a), restPointAt(original, b))).toBeCloseTo(distance(restPointAt(grown, a), restPointAt(grown, b)), 8);
  }
  const history = parseEditorHistory(JSON.stringify(editor.exportHistory()));
  expect(history).toBeDefined();
  const restored = new HairEditor(history!.current, history!);
  expect(restored.exportState()).toEqual(grownState);
  restored.undo(); expect(restored.exportState()).toEqual(recurlState);
  restored.undo(); expect(restored.exportState()).toEqual(cutState);
  restored.redo(); expect(restored.exportState()).toEqual(recurlState);
  restored.redo(); expect(restored.exportState()).toEqual(grownState);
});

it('re-curls only a middle interval while preserving the original suffix shape and history', async () => {
  const { restPointAt, restTangentAt } = await import('./arc-length');
  const editor = new HairEditor(createDemoHairState());
  editor.curlRange('C', { startS: 0.04, endS: 0.4, radius: 0.025, pitch: 0.08, phase: 0.3, direction: 1 });
  const before = editor.exportState();
  const original = before.strands.find((s) => s.id === 'C')!;
  const next = { startS: 0.12, endS: 0.24, radius: 0.015, pitch: 0.05, phase: 0.8, direction: -1 as const };
  expect(editor.curlRange('C', next).changed).toBe(true);
  const after = editor.exportState();
  const changed = after.strands.find((s) => s.id === 'C')!;
  expect(changed.curls).toHaveLength(3);
  expect(changed.curls[2]).toMatchObject({ startS: 0.24, endS: 0.4, radius: 0.025, pitch: 0.08, phase: 0.3, direction: 1 });
  expect(Number.isFinite(changed.curls[2].frameRoll)).toBe(true);
  const dist = (a: readonly number[], b: readonly number[]) => Math.hypot(...a.map((value, i) => value - b[i]));
  const dot = (a: readonly number[], b: readonly number[]) => a.reduce((sum, value, i) => sum + value * b[i], 0);
  for (let i = 0; i <= 12; i += 1) expect(dist(restPointAt(original, i / 100), restPointAt(changed, i / 100))).toBeLessThan(1e-9);
  const samples = [0.24, 0.26, 0.30, 0.35, 0.39];
  for (const a of samples) for (const b of samples) {
    expect(dist(restPointAt(original, a), restPointAt(original, b))).toBeCloseTo(dist(restPointAt(changed, a), restPointAt(changed, b)), 8);
    expect(dot(restTangentAt(original, a), restTangentAt(original, b))).toBeCloseTo(dot(restTangentAt(changed, a), restTangentAt(changed, b)), 8);
  }
  for (const boundary of [0.12, 0.24]) expect(dot(restTangentAt(changed, boundary - 1e-6), restTangentAt(changed, boundary + 1e-6))).toBeGreaterThan(0.999999);
  expect(after.strands.filter((s) => s.id !== 'C')).toEqual(before.strands.filter((s) => s.id !== 'C'));
  const history = parseEditorHistory(JSON.stringify(editor.exportHistory()))!;
  expect(history.version).toBe(4);
  const restored = new HairEditor(history.current, history);
  expect(restored.exportState()).toEqual(after);
  restored.undo(); expect(restored.exportState()).toEqual(before);
  restored.redo(); expect(restored.exportState()).toEqual(after);
  expect(restored.curlRange('C', { ...next, startS: 0.3, endS: 0.34 }).changed).toBe(true);
  expect(restored.exportState().strands.find((s) => s.id === 'C')!.curls.at(-1)?.frameRoll).toBeTypeOf('number');
});

it('preserves an untouched curl whose raw start overlaps the prior curl only within tolerance', async () => {
  const { restPointAt } = await import('./arc-length');
  const base = createDemoHairState();
  const first = { startS: 0.04, endS: 0.2000000005, radius: 0.025, pitch: 0.08, phase: 0.3, direction: 1 as const };
  const next = { startS: 0.2, endS: 0.35, radius: 0.04, pitch: 0.06, phase: 0.8, direction: -1 as const };
  const replacement = { startS: 0.15, endS: 0.2000000003, radius: 0.015, pitch: 0.04, phase: 1.1, direction: 1 as const };
  const makeState = (startS: number) => ({ ...base, strands: base.strands.map((strand) =>
    strand.id === 'C' ? { ...strand, curls: [first, { ...next, startS }] } : strand) });
  const original = parseHairState(JSON.stringify(makeState(next.startS)));
  const normalized = parseHairState(JSON.stringify(makeState(first.endS)));
  expect(original).toBeDefined();
  expect(normalized).toBeDefined();
  const actualEditor = new HairEditor(original!);
  const referenceEditor = new HairEditor(normalized!);
  expect(actualEditor.curlRange('C', replacement).changed).toBe(true);
  expect(referenceEditor.curlRange('C', replacement).changed).toBe(true);
  const actual = actualEditor.exportState().strands.find((strand) => strand.id === 'C')!;
  const reference = referenceEditor.exportState().strands.find((strand) => strand.id === 'C')!;
  const transported = actual.curls.find((curl) => curl.radius === next.radius)!;
  const { frameRoll, ...physicalParameters } = transported;
  expect(physicalParameters).toEqual(next);
  expect(Number.isFinite(frameRoll)).toBe(true);
  // The optional frame transports the existing shape; it must preserve the
  // untouched curl's internal distances while allowing a rigid change of pose.
  const prior = original!.strands.find((strand) => strand.id === 'C')!;
  const samples = Array.from({ length: 21 }, (_, index) => first.endS + (next.endS - first.endS) * index / 20);
  for (const a of samples) for (const b of samples) {
    const oldA = restPointAt(prior, a), oldB = restPointAt(prior, b);
    const newA = restPointAt(actual, a), newB = restPointAt(actual, b);
    const oldDistance = Math.hypot(...oldA.map((value, index) => value - oldB[index]));
    const newDistance = Math.hypot(...newA.map((value, index) => value - newB[index]));
    expect(Math.abs(oldDistance - newDistance)).toBeLessThan(1e-7);
  }
  for (const s of [0.21, 0.25, 0.3, 0.35]) {
    const a = restPointAt(actual, s), b = restPointAt(reference, s);
    expect(Math.hypot(...a.map((value, index) => value - b[index]))).toBeLessThan(1e-7);
  }
  expect(actualEditor.exportState().strands.filter((strand) => strand.id !== 'C')).toEqual(original!.strands.filter((strand) => strand.id !== 'C'));
  const history = parseEditorHistory(JSON.stringify(actualEditor.exportHistory()));
  expect(history).toBeDefined();
  const restored = new HairEditor(history!.current, history!);
  restored.undo(); expect(restored.exportState()).toEqual(original);
  restored.redo(); expect(restored.exportState()).toEqual(actualEditor.exportState());
});

it('protects unversioned data and an unstable retained curl frame', () => {
  const base = createDemoHairState();
  const tiny = { startS: 0.04, endS: 0.3, radius: 1e-20, pitch: 1, phase: 0.2, direction: 1 as const };
  const state = { ...base, strands: base.strands.map((strand) => strand.id === 'C' ? { ...strand, curls: [tiny] } : strand) };
  const editor = new HairEditor(state);
  const result = editor.curlRange('C', { startS: 0.1, endS: 0.2, radius: 0.02, pitch: 0.08, phase: 0.2, direction: 1 });
  expect(result.changed).toBe(false);
  expect(editor.exportState()).toEqual(state);
  expect(editor.canUndo).toBe(false);
  const malformed = { ...state, strands: state.strands.map((strand) => strand.id === 'C' ? { ...strand, curls: [{ ...tiny, frameRoll: 0.3 }] } : strand) };
  expect(parseHairState(JSON.stringify({ ...malformed, schemaVersion: 3 }))).toBeUndefined();
  expect(parseHairState(JSON.stringify(malformed))).toBeDefined();
  expect(parseEditorHistory(JSON.stringify({ version: 3, current: malformed, undo: [], redo: [] }))).toBeUndefined();
});

it('restores a recorded straight tail after curling only the visible cut tip', async () => {
  const { restPointAt, restTangentAt } = await import('./arc-length');
  const editor = new HairEditor(createDemoHairState());
  const initial = editor.exportState();
  const original = initial.strands.find((strand) => strand.id === 'C')!;
  expect(original.curls).toHaveLength(0);
  expect(editor.cutAt('C', 0.2).changed).toBe(true);
  const cut = editor.exportState();
  expect(editor.curlRange('C', { startS: 0.1, endS: 0.2, radius: 0.02, pitch: 0.08, phase: 0.3, direction: 1 }).changed).toBe(true);
  const curled = editor.exportState();
  expect(curled.strands.find((strand) => strand.id === 'C')!.curls[0].endS).toBeCloseTo(0.2);
  expect(editor.growBy('C', 0.2).changed).toBe(true);
  const grown = editor.exportState();
  const strand = grown.strands.find((item) => item.id === 'C')!;
  const distance = (a: readonly number[], b: readonly number[]) => Math.hypot(...a.map((value, i) => value - b[i]));
  const samples = [0.21, 0.25, 0.3, 0.35, 0.4];
  for (const a of samples) for (const b of samples) {
    expect(distance(restPointAt(strand, a), restPointAt(strand, b)))
      .toBeCloseTo(distance(restPointAt(original, a), restPointAt(original, b)), 8);
    const ta = restTangentAt(strand, a), tb = restTangentAt(strand, b);
    expect(ta.reduce((sum, value, i) => sum + value * tb[i], 0)).toBeCloseTo(1, 8);
  }
  expect(grown.strands.filter((item) => item.id !== 'C')).toEqual(initial.strands.filter((item) => item.id !== 'C'));
  const saved = parseEditorHistory(JSON.stringify(editor.exportHistory()));
  expect(saved).toBeDefined();
  const restored = new HairEditor(saved!.current, saved!);
  expect(restored.exportState()).toEqual(grown);
  restored.undo(); expect(restored.exportState()).toEqual(curled);
  restored.undo(); expect(restored.exportState()).toEqual(cut);
  restored.redo(); expect(restored.exportState()).toEqual(curled);
  restored.redo(); expect(restored.exportState()).toEqual(grown);
});

it('preserves tolerated overlapping records when re-curling and reloading history', () => {
  const base = createDemoHairState();
  const first = { startS: 0.04, endS: 0.2, radius: 0.025, pitch: 0.08, phase: 0.3, direction: 1 as const };
  const template = { radius: 0.04, pitch: 0.08, phase: 0.3, direction: -1 as const };
  const tiny1 = { ...template, startS: 0.1999999991, endS: 0.1999999992 };
  const tiny2 = { ...template, startS: 0.1999999983, endS: 0.1999999984 };
  const last = { ...template, startS: 0.1999999975, endS: 0.35 };
  const state = { ...base, strands: base.strands.map((strand) => strand.id === 'C' ? { ...strand, curls: [first, tiny1, tiny2, last] } : strand) };
  const parsed = parseHairState(JSON.stringify(state));
  expect(parsed).toBeDefined();
  const protectedEditor = new HairEditor(parsed!);
  const protectedHistory = protectedEditor.exportHistory();
  const unsafe = protectedEditor.curlRange('C', { startS: 0.15, endS: 0.3, radius: 0.015, pitch: 0.05, phase: 0.8, direction: 1 });
  expect(unsafe.changed).toBe(false);
  expect(unsafe.reason).toContain('原髮型已保留');
  expect(protectedEditor.exportHistory()).toEqual(protectedHistory);
  const editor = new HairEditor(parsed!);
  const before = editor.exportState();
  expect(editor.curlRange('C', { startS: 0.25, endS: 0.3, radius: 0.015, pitch: 0.05, phase: 0.8, direction: 1 }).changed).toBe(true);
  const after = editor.exportState();
  const previous = before.strands.find((strand) => strand.id === 'C')!;
  const updated = after.strands.find((strand) => strand.id === 'C')!;
  expect(updated.curls.slice(0, 3)).toEqual([first, tiny1, tiny2]);
  expect(updated.curls[3]).toMatchObject({ ...last, endS: 0.25 });
  expect(updated.curls[4]).toMatchObject({ startS: 0.25, endS: 0.3, radius: 0.015, pitch: 0.05, direction: 1 });
  expect(updated.curls[5]).toMatchObject({ ...last, startS: 0.3 });
  for (const s of [0, 0.1, 0.2, 0.21, 0.24]) {
    const a = pointAt(previous, s), b = pointAt(updated, s);
    expect(Math.hypot(...a.map((value, index) => value - b[index]))).toBeLessThan(1e-9);
  }
  expect(after.strands.filter((strand) => strand.id !== 'C')).toEqual(before.strands.filter((strand) => strand.id !== 'C'));
  const history = parseEditorHistory(JSON.stringify(editor.exportHistory()));
  expect(history).toBeDefined();
  const restored = new HairEditor(history!.current, history!);
  expect(restored.exportState()).toEqual(after);
  restored.undo(); expect(restored.exportState()).toEqual(before);
  restored.redo(); expect(restored.exportState()).toEqual(after);
});
