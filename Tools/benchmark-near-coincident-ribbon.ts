// Local synthetic stress diagnostic, not a device or gameplay benchmark.
import { createDemoHairState } from '../src/hair-core';
import { canRenderSnapshot } from '../src/runtime-budget';
import { fullHairSamples, visibleHairSamples, visibleTailIsCollapsed } from '../src/visible-hair';
import { buildVisibleRibbon } from '../src/visible-ribbon';

async function main(): Promise<void> {
  const head = { center: [0, 0, 0] as const, radii: [0.22, 0.2464, 0.2024] as const, clearance: 0.018 };
  const state = createDemoHairState();
  const strand = { ...state.strands[0], root: [0, 0.25, 0] as const, direction: [0, -1, 0] as const,
    length: 0.6, maximumLength: 0.6, curls: [{ startS: 0.01, endS: 0.0106, radius: 1e-15, pitch: 1e-6, phase: 0.3, direction: 1 as const }] };
  if (!canRenderSnapshot({ ...state, strands: [strand] })) throw new Error('Fixture rejected by the current guard');
  const samples = fullHairSamples(strand, head);
  if (visibleTailIsCollapsed(visibleHairSamples(strand, head, samples), strand.length)) throw new Error('Fixture is already hidden');
  const timings: number[] = [];
  let mesh = buildVisibleRibbon(samples, strand.length, 0.006, head);
  for (let i = 0; i < 5; i += 1) {
    const started = performance.now();
    mesh = buildVisibleRibbon(samples, strand.length, 0.006, head);
    timings.push(performance.now() - started);
  }
  const bytes = new Uint8Array(mesh.positions.byteLength + mesh.indices.byteLength);
  bytes.set(new Uint8Array(mesh.positions.buffer), 0);
  bytes.set(new Uint8Array(mesh.indices.buffer), mesh.positions.byteLength);
  const checksum = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((value) => value.toString(16).padStart(2, '0')).join('');
  const sorted = timings.slice().sort((a, b) => a - b);
  console.log(JSON.stringify({ samples: samples.length, vertices: mesh.positions.length / 3,
    triangles: mesh.indices.length / 3, medianRibbonMs: sorted[2], checksum }));
}
void main();
