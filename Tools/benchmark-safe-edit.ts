// Local Node benchmark, not a browser or target-device performance test.
// Run after changes with:
// ./node_modules/.bin/esbuild Tools/benchmark-safe-edit.ts --bundle --platform=node --format=cjs --outfile=/tmp/hair-safe-edit-bench.cjs
// node /tmp/hair-safe-edit-bench.cjs
import { performance } from 'node:perf_hooks';
import { createDemoHairState, HairEditor, parseEditorHistory, type HairState } from '../src/hair-core';
import { canRenderHistory } from '../src/runtime-budget';
import { applySafeEdit } from '../src/safe-edit';

function fixture(curlCount: number, length: number): HairState {
  const base = createDemoHairState();
  const curls = Array.from({ length: curlCount }, (_, index) => {
    const step = 0.2 / curlCount;
    return { startS: 0.01 + index * step, endS: 0.01 + (index + 0.5) * step, radius: 0.025, pitch: 0.08, phase: 0.3, direction: 1 as const };
  });
  return { ...base, strands: base.strands.map((strand) => strand.id === 'C'
    ? { ...strand, length, maximumLength: Math.max(0.6, length), curls } : strand) };
}

function median(sorted: readonly number[]): number {
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

for (const scenario of [
  { name: 'demo', curlCount: 0, length: 0.4 },
  { name: '50-curls', curlCount: 50, length: 0.4 },
  { name: '1000-curls-near-budget', curlCount: 1000, length: 1.95 },
]) {
  for (const eachSide of [0, 20]) {
    const state = fixture(scenario.curlCount, scenario.length);
    // Deliberately use full-size snapshots on both sides, rather than an
    // empty history; values are valid, but this is a synthetic stress case.
    const history = { version: 4 as const, current: state,
      undo: Array.from({ length: eachSide }, () => state), redo: Array.from({ length: eachSide }, () => state) };
    if (!parseEditorHistory(JSON.stringify(history)) || !canRenderHistory(history)) throw new Error(`Invalid fixture: ${scenario.name}`);
    const editor = new HairEditor(state, history);
    for (const operation of ['cut', 'no-op'] as const) {
      const times: number[] = [];
      const warmup = 5;
      const runs = 20;
      for (let index = 0; index < warmup + runs; index += 1) {
        const started = performance.now();
        const result = applySafeEdit(editor, (candidate) => candidate.cutAt('C', operation === 'cut' ? scenario.length - 0.005 : scenario.length + 1), (edit) => edit.changed);
        const elapsed = performance.now() - started;
        if (!result.accepted || result.result.changed !== (operation === 'cut')) throw new Error(`Unexpected ${operation} result for ${scenario.name}`);
        if (index >= warmup) times.push(elapsed);
      }
      times.sort((a, b) => a - b);
      process.stdout.write(`${JSON.stringify({ name: scenario.name, strands: state.strands.length, curls: scenario.curlCount,
        undo: eachSide, redo: eachSide, operation, runs, medianMs: median(times), p95Ms: times[Math.ceil(times.length * 0.95) - 1] })}\n`);
    }
  }
}
