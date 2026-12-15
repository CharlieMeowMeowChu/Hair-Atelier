// Repeatable desktop synthetic diagnostic, not a device or gameplay benchmark.
import { createHash } from 'node:crypto';
import { createDemoHairState } from '../src/hair-core';
import { canRenderSnapshot } from '../src/runtime-budget';
import { fullHairSamples } from '../src/visible-hair';
import { buildVisibleRibbon } from '../src/visible-ribbon';
import type { RibbonGeometryData } from '../src/ribbon-geometry';

const head = { center: [0, 0, 0] as const, radii: [0.22, 0.2464, 0.2024] as const, clearance: 0.018 };
const state = createDemoHairState();
const strand = { ...state.strands[0], root: [0, 0.5, 0] as const, direction: [0, 1, 0] as const,
  length: 0.1, maximumLength: 0.1,
  curls: [{ startS: 0.01, endS: 0.0100003, radius: 4.9e-11, pitch: 1e-15, phase: 0.3, direction: 1 as const }] };
if (!canRenderSnapshot({ ...state, strands: [strand] })) throw new Error('Fixture rejected by the current guard');
const samples = fullHairSamples(strand, head);
if (samples.length !== 8135) throw new Error(`Fixture changed: expected 8135 points, got ${samples.length}`);

function checksum(mesh: RibbonGeometryData): string {
  const hash = createHash('sha256');
  for (const key of ['positions', 'indices', 'sampleIndices'] as const) {
    const values = mesh[key];
    // Include the key, presence and length to distinguish absent data from
    // an empty typed array and avoid ambiguous concatenation boundaries.
    hash.update(`${key}:${values ? values.byteLength : 'absent'}:`);
    if (values) hash.update(new Uint8Array(values.buffer, values.byteOffset, values.byteLength));
  }
  return hash.digest('hex');
}

function measure(run: () => void): { medianMs: number; samplesMs: number[] } {
  run();
  run();
  const samplesMs: number[] = [];
  for (let i = 0; i < 5; i += 1) {
    const start = performance.now();
    run();
    samplesMs.push(performance.now() - start);
  }
  return { medianMs: [...samplesMs].sort((a, b) => a - b)[2], samplesMs };
}

let mesh = buildVisibleRibbon(samples, strand.length, 0.006, head);
const stress = measure(() => { mesh = buildVisibleRibbon(samples, strand.length, 0.006, head); });
const normal = state.strands.map((item) => ({ samples: fullHairSamples(item, head), length: item.length }));
const ordinary = measure(() => {
  for (let i = 0; i < 20; i += 1) for (const item of normal) buildVisibleRibbon(item.samples, item.length, 0.006, head);
});
console.log(JSON.stringify({ node: process.version, platform: process.platform, arch: process.arch,
  samples: samples.length, vertices: mesh.positions.length / 3, triangles: mesh.indices.length / 3,
  checksum: checksum(mesh), stress, ordinary: { rebuildsPerMeasurement: 20 * normal.length, ...ordinary } }));
