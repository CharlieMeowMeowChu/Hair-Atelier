import { describe, expect, it } from 'vitest';
import { createDemoHairState, HairEditor, type HairState } from './hair-core';
import { applySafeEdit } from './safe-edit';

function stateAt(length: number): HairState {
  const base = createDemoHairState();
  return { ...base, strands: base.strands.map((strand) => strand.id === 'C' ? { ...strand, length } : strand) };
}

function withFullHistory(): HairEditor {
  const current = stateAt(0.4);
  const undo = Array.from({ length: 20 }, (_, index) => stateAt(0.1 + index * 0.005));
  const redo = Array.from({ length: 20 }, (_, index) => stateAt(0.5 - index * 0.005));
  return new HairEditor(current, { undo, redo });
}

describe('candidate editor isolation', () => {
  it('preserves 40 historical snapshots while each editor traverses its own history repeatedly', () => {
    const original = withFullHistory();
    const before = original.exportHistory();
    const result = applySafeEdit(original, (draft) => draft.cutAt('B', 0.18), (edit) => edit.changed);
    expect(result.accepted).toBe(true);
    if (!result.accepted) return;
    const branch = result.editor;
    const branchBefore = branch.exportHistory();
    for (let index = 0; index < 20; index += 1) original.undo();
    for (let index = 0; index < 40; index += 1) original.redo();
    for (let index = 0; index < 20; index += 1) original.undo();
    expect(original.exportHistory()).toEqual(before);
    expect(branch.exportHistory()).toEqual(branchBefore);
    for (let index = 0; index < 20; index += 1) branch.undo();
    for (let index = 0; index < 20; index += 1) branch.redo();
    expect(branch.exportHistory()).toEqual(branchBefore);
    expect(original.exportHistory()).toEqual(before);
  });

  it('keeps two editors independent when cutting multiple strands, undoing, redoing and editing again', () => {
    const original = withFullHistory();
    const before = original.exportHistory();
    const result = applySafeEdit(original, (draft) => draft.cutManyAt([
      { strandId: 'B', arcLengthMeters: 0.18 }, { strandId: 'C', arcLengthMeters: 0.2 },
    ]), (edits) => edits.length > 0);
    expect(result.accepted).toBe(true);
    if (!result.accepted) return;
    expect(result.result.map((edit) => edit.strandId)).toEqual(['B', 'C']);
    const fork = result.editor;
    const afterCut = fork.exportHistory();
    expect(afterCut.undo).toHaveLength(20);
    expect(afterCut.undo.at(-1)).toEqual(before.current);
    expect(afterCut.redo).toHaveLength(0);
    expect(original.exportHistory()).toEqual(before);
    const exportedFork = fork.exportHistory();
    Reflect.set(exportedFork.current.strands[0].root, 0, 42);
    Reflect.set(exportedFork.undo[0].strands[0], 'length', 42);
    expect(fork.exportHistory()).toEqual(afterCut);
    expect(original.exportHistory()).toEqual(before);

    fork.undo();
    expect(fork.exportState()).toEqual(before.current);
    fork.redo();
    expect(fork.exportHistory()).toEqual(afterCut);
    fork.undo();
    fork.growBy('C', 0.03);
    expect(fork.canRedo).toBe(false);
    expect(original.exportHistory()).toEqual(before);

    const forkBeforeOriginalUndo = fork.exportHistory();
    original.undo();
    original.redo();
    expect(original.exportHistory()).toEqual(before);
    expect(fork.exportHistory()).toEqual(forkBeforeOriginalUndo);
  });

  it('keeps a reset destination independent of the caller and preserves the original editor', () => {
    const original = withFullHistory();
    const before = original.exportHistory();
    const resetTarget = stateAt(0.22);
    const result = applySafeEdit(original, (draft) => draft.resetTo(resetTarget), (changed) => changed);
    expect(result.accepted).toBe(true);
    if (!result.accepted) return;
    expect(result.result).toBe(true);
    const accepted = result.editor.exportHistory();
    Reflect.set(resetTarget.strands[0].root, 0, 42);
    expect(result.editor.exportHistory()).toEqual(accepted);
    expect(original.exportHistory()).toEqual(before);
    result.editor.undo();
    expect(result.editor.exportState()).toEqual(before.current);
    result.editor.redo();
    expect(result.editor.exportHistory()).toEqual(accepted);
  });

  it('keeps all history when an invalid reset is rejected, or a private no-op draft moves undo and redo', () => {
    const original = withFullHistory();
    const before = original.exportHistory();
    const invalid = { ...before.current, strands: [before.current.strands[0], before.current.strands[0]] };
    const rejected = applySafeEdit(original, (draft) => draft.resetTo(invalid), (changed) => changed);
    expect(rejected.accepted).toBe(false);
    expect(rejected.editor).toBe(original);
    expect(original.exportHistory()).toEqual(before);
    const noop = applySafeEdit(original, (draft) => { draft.undo(); draft.redo(); return false; }, (changed) => changed);
    expect(noop.accepted).toBe(true);
    expect(noop.editor).toBe(original);
    expect(original.exportHistory()).toEqual(before);
  });

  it('does not expose mutable initial values or exported state and history', () => {
    const initial = createDemoHairState();
    const past = stateAt(0.2);
    const future = stateAt(0.5);
    const editor = new HairEditor(initial, { undo: [past], redo: [future] });
    const baseline = editor.exportHistory();
    Reflect.set(initial.strands[0].root, 0, 99);
    Reflect.set(past.strands[0].direction, 1, 99);
    Reflect.set(future.strands[0], 'length', 99);
    const exported = editor.exportHistory();
    Reflect.set(exported.current.strands[0].root, 1, 99);
    Reflect.set(exported.undo[0].strands[0], 'length', 99);
    Reflect.set(exported.redo[0].strands[0].direction, 1, 99);
    const current = editor.exportState();
    Reflect.set(current.strands[0].root, 2, 99);
    expect(editor.exportHistory()).toEqual(baseline);
  });

  it('keeps accepted ties independent of the caller’s mutable anchor and tie data', () => {
    const original = withFullHistory();
    const before = original.exportHistory();
    const anchor: [number, number, number] = [0, 0.02, -0.18];
    const tie = { id: 'pony-low', anchor, gatherS: 0.16 };
    const result = applySafeEdit(original, (draft) => draft.tieStrands(['B', 'C', 'D'], tie), (edits) => edits.length > 0);
    expect(result.accepted).toBe(true);
    if (!result.accepted) return;
    expect(result.result).toHaveLength(3);
    const accepted = result.editor.exportHistory();
    anchor[0] = 4;
    tie.gatherS = 99;
    expect(result.editor.exportHistory()).toEqual(accepted);
    expect(original.exportHistory()).toEqual(before);
    result.editor.undo();
    result.editor.redo();
    expect(result.editor.exportHistory()).toEqual(accepted);
  });

  it('keeps accepted braids independent of the caller’s mutable axis origin', () => {
    const original = withFullHistory();
    const before = original.exportHistory();
    const axisOrigin: [number, number, number] = [0.04, 0.22, -0.02];
    const braid = { id: 'braid', axisOrigin, startS: 0.04, endS: 0.24, radius: 0.018, pitch: 0.055 };
    const result = applySafeEdit(original, (draft) => draft.braidStrands(['B', 'C', 'D'], braid), (edits) => edits.length > 0);
    expect(result.accepted).toBe(true);
    if (!result.accepted) return;
    expect(result.result).toHaveLength(3);
    const accepted = result.editor.exportHistory();
    axisOrigin[1] = 8;
    expect(result.editor.exportHistory()).toEqual(accepted);
    expect(original.exportHistory()).toEqual(before);
    result.editor.undo();
    result.editor.redo();
    expect(result.editor.exportHistory()).toEqual(accepted);
  });
});
