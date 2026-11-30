import { HairEditor, parseHairState } from './hair-core';
import { canRenderSnapshot } from './runtime-budget';

/** Apply new edits on a private copy. Previously loaded history has already
 * been validated; an edit retains only validated snapshots plus its new state. */
export function applySafeEdit<T>(
  editor: HairEditor,
  operation: (candidate: HairEditor) => T,
  changed: (result: T) => boolean,
): { accepted: true; editor: HairEditor; result: T } | { accepted: false; editor: HairEditor } {
  const history = editor.exportHistory();
  const candidate = new HairEditor(history.current, history);
  const result = operation(candidate);
  if (!changed(result)) return { accepted: true, editor, result };
  const state = candidate.exportState();
  if (!parseHairState(JSON.stringify(state)) || !canRenderSnapshot(state)) return { accepted: false, editor };
  return { accepted: true, editor: candidate, result };
}
