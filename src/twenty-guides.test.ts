import { describe, expect, it } from 'vitest';
import { HairEditor, parseEditorHistory, pointAt, type EditorHistory, type HairState, type Vec3 } from './hair-core';
import { canRenderHistory } from './runtime-budget';
import { applySafeEdit } from './safe-edit';

/** A synthetic guide fixture: this is not a full head of hair or device test. */
function twentyGuideState(): HairState {
  return {
    schemaVersion: 4,
    strands: Array.from({ length: 20 }, (_, index) => {
      const angle = index * 2 * Math.PI / 20;
      const root: Vec3 = [0.18 * Math.cos(angle), 0.2, 0.18 * Math.sin(angle)];
      return {
        id: `G${String(index).padStart(2, '0')}`,
        root,
        direction: [0.1 * Math.cos(angle), -1, 0.1 * Math.sin(angle)] as Vec3,
        length: 0.36 + (index % 5) * 0.015,
        maximumLength: 0.6,
        curls: index % 4 === 0 ? [{ startS: 0.1, endS: 0.2, radius: 0.012, pitch: 0.08, phase: 0.2, direction: -1 as const }] : [],
      };
    }),
  };
}

function strand(state: HairState, id: string) {
  const found = state.strands.find((item) => item.id === id);
  if (!found) throw new Error(`Missing strand ${id}`);
  return found;
}

function assertOtherGuidesAndRootsUnchanged(before: HairState, after: HairState, target: string): void {
  expect(after.strands.map((item) => item.id)).toEqual(before.strands.map((item) => item.id));
  for (const item of before.strands) {
    const next = strand(after, item.id);
    expect(next.root).toEqual(item.root);
    expect(pointAt(next, 0)).toEqual(item.root);
    if (item.id !== target) expect(next).toEqual(item);
  }
}

function assertRetainedSamples(reference: ReturnType<typeof strand>, actual: ReturnType<typeof strand>, end: number): void {
  let maxError = 0;
  for (let index = 0; index <= 100; index += 1) {
    const s = end * index / 100;
    const a = pointAt(reference, s), b = pointAt(actual, s);
    maxError = Math.max(maxError, Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]));
  }
  expect(maxError).toBeLessThanOrEqual(0.0005);
}

function accept(editor: HairEditor, operation: Parameters<typeof applySafeEdit<{ changed: boolean }>>[1]): HairEditor {
  const result = applySafeEdit(editor, operation, (edit) => edit.changed);
  expect(result.accepted).toBe(true);
  if (!result.accepted) throw new Error('Fixture operation unexpectedly rejected by safety preflight');
  expect(result.result.changed).toBe(true);
  return result.editor;
}

describe('twenty guide strands: core combination', () => {
  it('keeps 19 guides and all roots unchanged through curl, cut, grow and serialized undo/redo', () => {
    const initial = twentyGuideState();
    const initialHistory: EditorHistory = { version: 4, current: initial, undo: [], redo: [] };
    expect(initial.strands).toHaveLength(20);
    expect(new Set(initial.strands.map((item) => item.id)).size).toBe(20);
    expect(parseEditorHistory(JSON.stringify(initialHistory))).toEqual(initialHistory);
    expect(canRenderHistory(initialHistory)).toBe(true);

    const target = 'G07';
    let editor = new HairEditor(initial);
    editor = accept(editor, (draft) => draft.curlRange(target, { startS: 0.04, endS: 0.35, radius: 0.025, pitch: 0.08, phase: 0.3, direction: 1 }));
    const curled = editor.exportState();
    assertOtherGuidesAndRootsUnchanged(initial, curled, target);
    editor = accept(editor, (draft) => draft.cutAt(target, 0.22));
    const cut = editor.exportState();
    expect(strand(cut, target).length).toBeCloseTo(0.22, 12);
    expect(strand(cut, target).curls).toEqual(strand(curled, target).curls);
    assertOtherGuidesAndRootsUnchanged(initial, cut, target);
    assertRetainedSamples(strand(curled, target), strand(cut, target), 0.22);

    editor = accept(editor, (draft) => draft.growBy(target, 0.1));
    const grown = editor.exportState();
    expect(strand(grown, target).length).toBeCloseTo(0.32, 12);
    expect(strand(grown, target).curls).toEqual(strand(curled, target).curls);
    assertOtherGuidesAndRootsUnchanged(initial, grown, target);
    assertRetainedSamples(strand(curled, target), strand(grown, target), 0.32);

    const saved = editor.exportHistory();
    expect(canRenderHistory(saved)).toBe(true);
    const loaded = parseEditorHistory(JSON.stringify(saved));
    expect(loaded).toEqual(saved);
    if (!loaded) throw new Error('Failed to parse valid 20-guide history');
    const reopened = new HairEditor(loaded.current, loaded);
    for (const expected of [cut, curled, initial]) {
      expect(reopened.canUndo).toBe(true);
      reopened.undo();
      expect(reopened.exportState()).toEqual(expected);
    }
    for (const expected of [curled, cut, grown]) {
      expect(reopened.canRedo).toBe(true);
      reopened.redo();
      expect(reopened.exportState()).toEqual(expected);
    }
    expect(reopened.exportHistory()).toEqual(saved);
  });

  it('selects each of the 20 stable IDs without modifying any other guide', () => {
    const initial = twentyGuideState();
    for (const item of initial.strands) {
      const editor = accept(new HairEditor(initial), (draft) => draft.cutAt(item.id, 0.18));
      const changed = editor.exportState();
      expect(strand(changed, item.id).length).toBeCloseTo(0.18, 12);
      assertOtherGuidesAndRootsUnchanged(initial, changed, item.id);
      editor.undo();
      expect(editor.exportState()).toEqual(initial);
      editor.redo();
      expect(editor.exportState()).toEqual(changed);
    }
  });
});
