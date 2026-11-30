import { describe, expect, it } from 'vitest';
import { createDemoHairState, HairEditor, parseEditorHistory, type HairState } from './hair-core';
import { canRenderHistory, canRenderSnapshot } from './runtime-budget';
import { applySafeEdit } from './safe-edit';

function stateAt(length: number): HairState {
  const base = createDemoHairState();
  return { ...base, strands: base.strands.map((strand) => strand.id === 'C' ? { ...strand, length } : strand) };
}

function complexNearLimit(): HairState {
  const base = createDemoHairState();
  const curls = Array.from({ length: 1000 }, (_, index) => ({
    startS: 0.01 + index * 0.0002, endS: 0.0101 + index * 0.0002,
    radius: 0.025, pitch: 0.08, phase: 0.3, direction: 1 as const,
  }));
  return { ...base, strands: base.strands.map((strand) => strand.id === 'C'
    ? { ...strand, length: 1.95, maximumLength: 1.95, curls } : strand) };
}

describe('safe edit transaction', () => {
  it('rejects growth beyond render budget without changing current, full undo or full redo history', () => {
    const current = complexNearLimit();
    const stored = {
      version: 4 as const, current,
      undo: Array.from({ length: 20 }, (_, index) => stateAt((10 + index) / 100)),
      redo: Array.from({ length: 20 }, (_, index) => stateAt((49 - index) / 100)),
    };
    const parsed = parseEditorHistory(JSON.stringify(stored));
    expect(parsed).toBeDefined();
    expect(canRenderHistory(parsed!)).toBe(true);
    const editor = new HairEditor(parsed!.current, parsed!);
    const before = editor.exportHistory();
    const candidate = new HairEditor(before.current, before);
    expect(candidate.growBy('C', 0.05).changed).toBe(true);
    expect(canRenderSnapshot(candidate.exportState())).toBe(false);

    const result = applySafeEdit(editor, (draft) => draft.growBy('C', 0.05), (edit) => edit.changed);
    expect(result.accepted).toBe(false);
    expect(result.editor).toBe(editor);
    expect(editor.exportHistory()).toEqual(before);
    expect(editor.canUndo).toBe(true);
    expect(editor.canRedo).toBe(true);
    expect(parseEditorHistory(JSON.stringify(editor.exportHistory()))).toEqual(before);
  });

  it('accepts ordinary growth and preserves undo/redo across serialization', () => {
    const editor = new HairEditor(createDemoHairState());
    editor.growBy('C', 0.05);
    editor.growBy('C', 0.05);
    editor.undo();
    const before = editor.exportHistory();
    expect(editor.canRedo).toBe(true);
    const result = applySafeEdit(editor, (draft) => draft.growBy('C', 0.05), (edit) => edit.changed);
    expect(result.accepted).toBe(true);
    if (!result.accepted) return;
    expect(result.result.changed).toBe(true);
    expect(editor.exportHistory()).toEqual(before);
    const saved = result.editor.exportHistory();
    expect(canRenderHistory(saved)).toBe(true);
    const parsed = parseEditorHistory(JSON.stringify(saved));
    expect(parsed).toEqual(saved);
    const reloaded = new HairEditor(parsed!.current, parsed!);
    reloaded.undo();
    expect(reloaded.exportState()).toEqual(before.current);
    reloaded.redo();
    expect(reloaded.exportHistory()).toEqual(saved);
  });

  it('keeps an existing redo stack and original editor for a no-op', () => {
    const editor = new HairEditor(createDemoHairState());
    editor.growBy('C', 0.05);
    editor.undo();
    const before = editor.exportHistory();
    const result = applySafeEdit(editor, (draft) => draft.cutAt('C', 1), (edit) => edit.changed);
    expect(result.accepted).toBe(true);
    if (!result.accepted) return;
    expect(result.result.changed).toBe(false);
    expect(result.editor).toBe(editor);
    expect(editor.exportHistory()).toEqual(before);
    expect(editor.canRedo).toBe(true);
  });

  it('rejects an invalid candidate even when its numerical render budget is safe', () => {
    const editor = new HairEditor(createDemoHairState());
    const before = editor.exportHistory();
    const invalid = { ...before.current, strands: [before.current.strands[0], before.current.strands[0]] };
    expect(canRenderSnapshot(invalid)).toBe(true);
    const result = applySafeEdit(editor, (draft) => draft.resetTo(invalid), (changed) => changed);
    expect(result.accepted).toBe(false);
    expect(editor.exportHistory()).toEqual(before);
  });
});
